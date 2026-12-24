import fs from 'node:fs';
import path from 'node:path';
import { runCorpusIngestCli } from '../src/lib/pinecone/ingest';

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
  const report = await runCorpusIngestCli(process.argv.slice(2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('Corpus ingestion failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
