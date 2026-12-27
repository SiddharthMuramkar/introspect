#!/usr/bin/env tsx
import { checkPrivateContentOverlap } from '../src/lib/look-lock/private-overlap';

async function main() {
  let privateDir: string | undefined;
  for (let i = 2; i < process.argv.length; i += 1) {
    if (process.argv[i] === '--private-dir' && process.argv[i + 1]) {
      privateDir = process.argv[i + 1];
      i += 1;
    }
  }

  const report = await checkPrivateContentOverlap({
    repoRoot: process.cwd(),
    privateDir,
  });

  if (report.skipped) {
    console.log('Private content directory not present; skipping sample overlap check.');
    process.exit(0);
  }

  // Safe output only: counts, IDs, file paths, numeric scores (NEVER private text)
  console.log(JSON.stringify(report, null, 2));

  if (!report.ok) {
    console.error(
      `Found ${report.overlaps.length} overlap(s) between sample fixtures and private graded content.`
    );
    process.exit(1);
  }

  console.log(
    `Verified zero graded wording overlap (${report.sampleTextsScanned} sample texts checked against ${report.privateTextsScanned} private graded texts).`
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
