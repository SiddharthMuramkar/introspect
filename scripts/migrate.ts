import fs from 'node:fs';
import path from 'node:path';
import { runMigrations } from '../src/lib/db/migrate';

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
  const result = await runMigrations();
  console.log(
    JSON.stringify({
      ok: true,
      applied: result.applied,
      skipped: result.skipped,
      total: result.total,
    })
  );
}

main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
