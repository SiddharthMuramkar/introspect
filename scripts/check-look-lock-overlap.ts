#!/usr/bin/env tsx
import { normalizeExamCode } from '../src/lib/content/exam-registry';
import { checkPrivateContentOverlap } from '../src/lib/look-lock/private-overlap';

async function main() {
  let privateDir: string | undefined;
  let rawExamCode: string | undefined;

  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === '--private-dir') {
      const val = process.argv[i + 1];
      if (!val || val.startsWith('--')) {
        throw new Error('Missing value for --private-dir');
      }
      privateDir = val;
      i += 1;
    } else if (arg.startsWith('--private-dir=')) {
      const val = arg.slice('--private-dir='.length);
      if (!val) {
        throw new Error('Missing value for --private-dir');
      }
      privateDir = val;
    } else if (arg === '--exam') {
      const val = process.argv[i + 1];
      if (!val || val.startsWith('--')) {
        throw new Error('Missing value for --exam');
      }
      rawExamCode = val;
      i += 1;
    } else if (arg.startsWith('--exam=')) {
      const val = arg.slice('--exam='.length);
      if (!val) {
        throw new Error('Missing value for --exam');
      }
      rawExamCode = val;
    }
  }

  // Validates production exam codes in normal shells and gates explicit `--exam demo-f`
  // strictly behind the non-production test-adapter gate (`NODE_ENV === 'test' || INTROSPECT_TEST_ADAPTERS === '1'`).
  const examCode = rawExamCode !== undefined ? normalizeExamCode(rawExamCode) : null;

  const report = await checkPrivateContentOverlap({
    repoRoot: process.cwd(),
    privateDir,
    examCode,
  });

  if (report.skipped) {
    console.log('Private content directory not present; skipping sample overlap check.');
    process.exit(0);
  }

  // Safe output only: counts, IDs, file paths, numeric scores (NEVER private text)
  console.log(JSON.stringify(report, null, 2));

  if (!report.ok) {
    if (report.error) {
      console.error(report.error);
    } else {
      console.error(
        `Found ${report.overlaps.length} overlap(s) between sample fixtures and private graded content.`
      );
    }
    process.exit(1);
  }

  console.log(
    `Verified zero graded wording overlap (${report.sampleTextsScanned} sample texts checked against ${report.privateTextsScanned} private graded texts across ${report.privateFilesScanned} private file(s)).`
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
