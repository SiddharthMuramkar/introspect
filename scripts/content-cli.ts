import fs from 'node:fs';
import path from 'node:path';
import { toSafeAggregateReleaseGatesReport } from '../src/lib/content/qa/safe-aggregate';
import { ReleaseGateError, runContentCliDetailed } from '../src/lib/content/release-cli';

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

const safeAggregateRequested =
  process.argv.includes('--safe-aggregate-only') ||
  (process.argv[2] === 'validate' && process.argv.includes('--private-dir'));

async function main() {
  loadDotEnvDefaults();
  const result = await runContentCliDetailed(process.argv.slice(2));
  console.log(result.output);
  if (result.exitCode !== 0) {
    process.exit(result.exitCode);
  }
}

main().catch((err) => {
  if (safeAggregateRequested) {
    if (err instanceof ReleaseGateError) {
      console.log(JSON.stringify(toSafeAggregateReleaseGatesReport(err.report), null, 2));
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
    process.exit(1);
  }

  if (err instanceof ReleaseGateError) {
    console.error(err.message);
  } else {
    console.error('Content CLI failed:', err instanceof Error ? err.message : String(err));
  }
  process.exit(1);
});
