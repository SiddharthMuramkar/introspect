import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { cases } from './beginner/cases';
import { parseFlags } from './lib/eval-run';
import { loadDotEnvDefaults } from './lib/load-dotenv';

async function main() {
  const { switches, values } = parseFlags(process.argv.slice(2), {
    switches: ['--list', '--sources-only', '--baseline'],
    values: ['--out', '--namespace', '--private-dir'],
  });
  if (switches.has('--list')) return console.log(JSON.stringify(cases));
  if (!switches.has('--sources-only')) {
    if (spawnSync('claude', ['--version']).status !== 0) {
      throw new Error('Claude Code is required. Install claude and sign in before running.');
    }
    if (process.env.CI) throw new Error('Manual evaluation only. CI cannot call real models.');
  }
  loadDotEnvDefaults();
  const out = values['--out'];
  const namespace = values['--namespace'] ?? process.env.PINECONE_NAMESPACE;
  if (!out || !namespace || !values['--private-dir']) {
    throw new Error('Pass --out <path> --private-dir <path> --namespace <read namespace>.');
  }
  process.env.INTROSPECT_TEST_ADAPTERS = '1';
  // Match the server's ESM-only WorkOS dependency and server-only guard under tsx.
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@workos-inc/')) return next(specifier, { conditions: [...context.conditions, 'import'] });
      if (specifier.endsWith('server-only')) return next(specifier, { conditions: [...context.conditions, 'react-server'] });
      return next(specifier);
    },
  });
  const { collect } = await import('./beginner/collect');
  await collect(out, namespace, values['--private-dir'], switches.has('--sources-only'));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
