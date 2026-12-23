import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

function checkVitest(report) {
  assert(
    report.success === true &&
      Number.isSafeInteger(report.numPassedTests) &&
      report.numPassedTests > 0 &&
      report.numPassedTests === report.numTotalTests &&
      report.numFailedTests === 0 &&
      report.numPendingTests === 0 &&
      report.numTodoTests === 0 &&
      report.testResults.length > 0 &&
      report.testResults.every((file) => file.status === 'passed'),
    'Vitest must report at least one test and zero failed, skipped, or todo tests.'
  );
  return report.numPassedTests;
}

function collectBrowserTests(suites) {
  return suites.flatMap((suite) => [
    ...suite.specs.flatMap((spec) => spec.tests),
    ...collectBrowserTests(suite.suites ?? []),
  ]);
}

function checkPlaywright(report, projects) {
  const tests = collectBrowserTests(report.suites);
  assert(
    report.errors.length === 0 &&
      tests.length > 0 &&
      report.stats.expected === tests.length &&
      report.stats.unexpected === 0 &&
      report.stats.flaky === 0 &&
      report.stats.skipped === 0 &&
      tests.every(
        (test) =>
          test.expectedStatus === 'passed' &&
          test.status === 'expected' &&
          test.results.length === 1 &&
          test.results[0].status === 'passed' &&
          projects.includes(test.projectName)
      ) &&
      projects.every((project) => tests.some((test) => test.projectName === project)),
    'Playwright must run every requested project and report only tests that passed on their first attempt.'
  );
  return tests.length;
}

try {
  const [framework, reportPath, ...projects] = process.argv.slice(2);
  assert(
    reportPath &&
      ((framework === 'vitest' && projects.length === 0) ||
        (framework === 'playwright' && projects.length > 0)),
    'Usage: check-test-report.mjs vitest <report> | playwright <report> <project> [project...]'
  );
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  const passed = framework === 'vitest' ? checkVitest(report) : checkPlaywright(report, projects);
  console.log(`${framework} report verified ${passed} passing tests.`);
} catch (error) {
  console.error(`CI test report check failed: ${error.message}`);
  process.exitCode = 1;
}
