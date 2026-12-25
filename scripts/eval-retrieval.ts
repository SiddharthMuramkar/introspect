import {
  formatEvalReportJson,
  runEvalRetrievalCli,
} from '../src/lib/pinecone/eval';
import { loadDotEnvDefaults } from './lib/load-dotenv';

async function main() {
  loadDotEnvDefaults();
  const { exitCode, report, markdown } = await runEvalRetrievalCli(process.argv.slice(2));
  console.log(markdown);
  if (!process.argv.includes('--out-json')) {
    console.log(formatEvalReportJson(report));
  }
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}

main().catch((err) => {
  console.error('Retrieval eval failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
