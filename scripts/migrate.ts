import { runMigrations } from '../src/lib/db/migrate';
import { loadDotEnvDefaults } from './lib/load-dotenv';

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
