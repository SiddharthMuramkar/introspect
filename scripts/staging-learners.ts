import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadEnvKeys } from './lib/env-file';
import {
  DEFAULT_EMAIL_TEMPLATE,
  DEFAULT_LEARNERS_FILE,
  createStagingLearners,
  deleteStagingLearners,
} from './lib/staging-learners';

const HELP = `Usage: pnpm exec tsx scripts/staging-learners.ts <create|delete> [options]

Creates or deletes the test Learners for the Staging check (docs/staging.md). It refuses every
WorkOS environment that is not introspect Staging. It is safe to run twice.

  --dry-run                 Show what would happen. Changes nothing
  --count <n>               Learners that should exist after create (default 14, seven per run)
  --env-file <path>         Read WORKOS_CLIENT_ID and WORKOS_API_KEY from this file
  --file <path>             Where the passwords go (default ${DEFAULT_LEARNERS_FILE})
  --email-template <text>   Default ${DEFAULT_EMAIL_TEMPLATE}
`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean', default: false },
      count: { type: 'string', default: '14' },
      'env-file': { type: 'string' },
      file: { type: 'string', default: DEFAULT_LEARNERS_FILE },
      'email-template': { type: 'string', default: DEFAULT_EMAIL_TEMPLATE },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const command = positionals[0];
  if (values.help || positionals.length !== 1 || (command !== 'create' && command !== 'delete')) {
    console.log(HELP);
    if (!values.help) process.exitCode = 1;
    return;
  }
  const env = loadEnvKeys(['WORKOS_CLIENT_ID', 'WORKOS_API_KEY'], values['env-file']);
  const shared = {
    clientId: env.WORKOS_CLIENT_ID ?? '',
    apiKey: env.WORKOS_API_KEY ?? '',
    file: path.resolve(values.file),
    dryRun: values['dry-run'],
    log: (line: string) => console.log(line),
  };
  if (command === 'create') {
    await createStagingLearners({
      ...shared,
      count: Number(values.count),
      emailTemplate: values['email-template'],
    });
  } else {
    await deleteStagingLearners(shared);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : 'Failed.');
    process.exitCode = 1;
  });
}
