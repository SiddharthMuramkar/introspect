import { runDriftMonitorCli } from '../src/lib/pinecone/drift';
import { loadDotEnvDefaults } from './lib/load-dotenv';

async function main() {
  loadDotEnvDefaults();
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
