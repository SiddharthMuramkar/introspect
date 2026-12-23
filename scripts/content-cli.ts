import fs from 'node:fs';
import path from 'node:path';
import { runContentCli } from '../src/lib/content/release-cli';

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

async function main() {
  loadDotEnvDefaults();
  const result = await runContentCli(process.argv.slice(2));
  console.log(JSON.stringify(result));
}

main().catch((err) => {
  console.error('Content CLI failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
