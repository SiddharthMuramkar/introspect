import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [framework, reportPath, outputPath] = process.argv.slice(2);
if (!['vitest', 'playwright'].includes(framework) || !reportPath || !outputPath) {
  throw new Error('Usage: write-failure-summary.mjs <vitest|playwright> <report> <output>');
}

const publicTests = new Set(
  execFileSync('git', ['ls-files', '-z', '--', 'tests/'], { encoding: 'utf8' }).split('\0')
);
const failures = [];
const resultStatuses = new Set(['failed', 'timedOut', 'skipped', 'interrupted', 'flaky', 'todo', 'pending']);
const maxFailures = 100;

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function record(file, line, status, baseDir = process.cwd()) {
  if (failures.length >= maxFailures) return;
  const relativeFile = typeof file === 'string'
    ? path.relative(process.cwd(), path.resolve(baseDir, file)).split(path.sep).join('/')
    : '';
  const publicFile = publicTests.has(relativeFile) && /^tests\/[A-Za-z0-9._/-]+$/.test(relativeFile);
  failures.push({
    file: publicFile ? relativeFile : null,
    line: publicFile ? count(line) : null,
    status: resultStatuses.has(status) ? status : 'unexpected',
  });
}

function vitest(report) {
  for (const file of report.testResults) {
    const invalidTests = file.assertionResults.filter((test) => test.status !== 'passed');
    for (const test of invalidTests) record(file.name, test.location?.line, test.status);
    if (invalidTests.length === 0 && file.status !== 'passed') record(file.name, null, file.status);
  }
  return {
    total: count(report.numTotalTests),
    failed: count(report.numFailedTests),
    skipped: count(report.numPendingTests),
    todo: count(report.numTodoTests),
  };
}

function playwright(report) {
  const testRoot = typeof report.config?.rootDir === 'string' && report.config.rootDir
    ? path.resolve(report.config.rootDir)
    : process.cwd();
  function visit(suite) {
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        if (test.status !== 'expected' || test.expectedStatus !== 'passed' ||
            test.results.length !== 1 || test.results[0].status !== 'passed') {
          const status = test.status === 'flaky' ? 'flaky' :
            test.results.find((result) => result.status !== 'passed')?.status ?? test.status;
          record(spec.file, spec.line, status, testRoot);
        }
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  for (const suite of report.suites) visit(suite);
  return {
    passed: count(report.stats.expected),
    failed: count(report.stats.unexpected),
    flaky: count(report.stats.flaky),
    skipped: count(report.stats.skipped),
    errors: count(report.errors.length),
  };
}

let summary;
try {
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  const counts = framework === 'vitest' ? vitest(report) : playwright(report);
  summary = { framework, report: 'available', counts, failures };
} catch {
  summary = { framework, report: 'missing-or-invalid' };
}
await writeFile(outputPath, JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 });
