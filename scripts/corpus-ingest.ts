import { runCorpusIngestCli } from '../src/lib/pinecone/ingest';
import { loadDotEnvDefaults } from './lib/load-dotenv';

async function main() {
  loadDotEnvDefaults();
  const report = await runCorpusIngestCli(process.argv.slice(2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('Corpus ingestion failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
