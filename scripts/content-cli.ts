import fs from 'node:fs';
import path from 'node:path';
import {
  formatSafeAggregateReleaseGatesMarkdown,
  toSafeAggregateReleaseGatesReport,
} from '../src/lib/content/qa/safe-aggregate';
import { formatReleaseGatesMarkdown } from '../src/lib/content/qa/types';
import { ReleaseGateError, runContentCliDetailed } from '../src/lib/content/release-cli';
import { closeDbPools } from '../src/lib/db/pool';

function loadDotEnvDefaults(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (process.env[key] !== undefined) continue;
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    process.env[key] = val;
  }
}

function isTruthyBooleanFlag(args: ReadonlyArray<string>, flagName: string): boolean {
  const prefix = `--${flagName}`;
  for (const arg of args) {
    if (arg === prefix) return true;
    if (arg.startsWith(`${prefix}=`)) {
      const val = arg.slice(prefix.length + 1).trim().toLowerCase();
      return val !== 'false' && val !== '0' && val !== '';
    }
  }
  return false;
}

function hasValueFlag(args: ReadonlyArray<string>, flagName: string): boolean {
  const prefix = `--${flagName}`;
  return args.some((arg) => arg === prefix || arg.startsWith(`${prefix}=`));
}

const cliArgs = process.argv.slice(2);
const cliCommand = cliArgs[0] ?? '';
const safeAggregateRequested =
  isTruthyBooleanFlag(cliArgs, 'safe-aggregate-only') ||
  ((cliCommand === 'validate' ||
    cliCommand === 'publish' ||
    cliCommand === 'activate' ||
    cliCommand === 'open-course') &&
    hasValueFlag(cliArgs, 'private-dir'));
const markdownRequested = isTruthyBooleanFlag(cliArgs, 'markdown');

async function main() {
  loadDotEnvDefaults();
  try {
    const result = await runContentCliDetailed(cliArgs);
    console.log(result.output);
    if (result.exitCode !== 0) {
      process.exitCode = result.exitCode;
    }
  } finally {
    await closeDbPools();
  }
}

main().catch(async (err) => {
  try {
    if (safeAggregateRequested) {
      if (err instanceof ReleaseGateError) {
        const safe = toSafeAggregateReleaseGatesReport(err.report);
        console.log(
          markdownRequested
            ? formatSafeAggregateReleaseGatesMarkdown(safe)
            : JSON.stringify(safe, null, 2)
        );
      } else {
        console.log(
          JSON.stringify(
            {
              mode: 'safe_aggregate_only',
              ok: false,
              errorCode: 'CLI_EXECUTION_FAILED',
            },
            null,
            2
          )
        );
      }
    } else if (err instanceof ReleaseGateError) {
      if (markdownRequested) {
        console.log(formatReleaseGatesMarkdown(err.report));
      } else {
        console.error(err.message);
      }
    } else {
      console.error('Content CLI failed:', err instanceof Error ? err.message : String(err));
    }
  } finally {
    await closeDbPools();
  }
  process.exit(1);
});
