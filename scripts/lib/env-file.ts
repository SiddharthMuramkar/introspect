import fs from 'node:fs';
import { parseEnv } from 'node:util';

/** Reads only the named keys, so the other secrets in a shared .env never enter this process. */
export function loadEnvKeys<K extends string>(
  keys: readonly K[],
  file?: string
): Partial<Record<K, string>> {
  const fromFile = file ? parseEnv(fs.readFileSync(file, 'utf8')) : {};
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = (file ? fromFile[key] : process.env[key])?.trim();
    if (value) out[key] = value;
  }
  return out;
}
