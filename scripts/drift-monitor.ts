import fs from 'node:fs';
import path from 'node:path';
import { runDriftMonitorCli } from '../src/lib/pinecone/drift';

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

async function main() {
  loadDotEnv();
  const { exitCode, report, markdown } = await runDriftMonitorCli(process.argv.slice(2));
  console.log(markdown);
  if (!process.argv.includes('--out-json') && !process.argv.includes('--public-safe-only')) {
    console.log(JSON.stringify(report, null, 2));
  }
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}

main().catch((err) => {
  console.error('Drift monitor failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
