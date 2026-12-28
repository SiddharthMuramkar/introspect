import { registerHooks } from 'node:module';
import { cases } from './beginner/cases';
import { requireClaudeCode } from './beginner/claude-check';
import { parseFlags } from './lib/eval-run';
import { loadDotEnvDefaults } from './lib/load-dotenv';

const NOT_BUILT = ['--grade', '--report', '--save-baseline', '--control', '--regrade'];

/** Never print a key or the index host, even inside an error from a library. */
function withoutSecrets(message: string): string {
  const secrets = [process.env.PINECONE_API_KEY, process.env.PINECONE_INDEX_HOST?.replace(/^https?:\/\//, ''), process.env.LITHOSAI_API_KEY];
  return secrets.reduce<string>((text, secret) => (secret ? text.replaceAll(secret, '<hidden>') : text), message);
}

async function main() {
  const argv = process.argv.slice(2);
  // Grading, scoring and reports (#153) go here. Until then these modes, and a run without a mode, refuse.
  const unbuilt = argv.find(arg => NOT_BUILT.includes(arg.split('=')[0]));
  if (unbuilt || argv.length === 0) throw new Error(`${unbuilt ?? 'A full run'} is not built yet. Nothing was tested.`);

  const { switches, values } = parseFlags(argv, {
    switches: ['--list', '--sources-only', '--collect'],
    values: ['--out', '--namespace', '--private-dir', '--only', '--learners'],
  });
  if (switches.has('--list')) return console.log(JSON.stringify(cases));

  const sourcesOnly = switches.has('--sources-only');
  if (sourcesOnly === switches.has('--collect')) throw new Error('Pass --collect or --sources-only. A full run is not built yet.');
  if (process.env.CI) throw new Error('Start this test by hand. CI must not call real models.');
  if (!sourcesOnly) requireClaudeCode();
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
  const { collectLive } = await import('./beginner/collect');
  await collectLive({
    out: values['--out'],
    namespace,
    privateDir,
    sourcesOnly,
    only: values['--only']?.split(','),
    learnersAtOnce: values['--learners'] ? Number(values['--learners']) : undefined,
  });
}

main().catch(error => {
  console.error(withoutSecrets(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
