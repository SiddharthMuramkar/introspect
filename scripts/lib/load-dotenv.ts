import fs from 'node:fs';
import path from 'node:path';

/**
 * Loads default KEY=VALUE pairs from `.env` in `cwd` into `process.env`
 * without overriding variables that are already set in the environment.
 *
 * Supports optional leading `export `, matching single/double quote pairs,
 * blank lines, `#` comments, and CRLF line endings.
 */
export function loadDotEnvDefaults(cwd: string = process.cwd()): void {
  const envPath = path.resolve(cwd, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = /^export\s+/.test(trimmed)
      ? trimmed.replace(/^export\s+/, '').trim()
      : trimmed;
    const eq = withoutExport.indexOf('=');
    if (eq === -1) continue;
    const key = withoutExport.slice(0, eq).trim();
    if (!key || process.env[key] !== undefined) continue;
    let val = withoutExport.slice(eq + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}
