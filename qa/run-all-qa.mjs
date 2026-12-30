import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { RES_DIR, REPO_ROOT, countRemainingQaTenants } from './lib/qa_harness.mjs';
import { runFunctionalSuite } from './suites/functional_50.mjs';
import { runUiUxSuite } from './suites/ui_ux_25.mjs';
import { runSecuritySuite } from './suites/security_20.mjs';
import { runPaymentsBillingSuite } from './suites/payments_billing_20.mjs';
import { runEdgeCasesSuite } from './suites/edge_cases_30.mjs';
import { runPerformanceSuite } from './suites/performance_15.mjs';
import { runRegressionSuite } from './suites/regression_20.mjs';

async function main() {
  const aggregateOnly = process.argv.includes('--aggregate');
  const startedAt = new Date().toISOString();
  const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf-8' }).trim();
  const suiteEntries = [
    ['functional_50.json', runFunctionalSuite],
    ['ui_ux_25.json', runUiUxSuite],
    ['security_20.json', runSecuritySuite],
    ['payments_billing_20.json', runPaymentsBillingSuite],
    ['edge_cases_30.json', runEdgeCasesSuite],
    ['performance_15.json', runPerformanceSuite],
    ['regression_20.json', runRegressionSuite],
  ];

  const suites = [];
  if (aggregateOnly) {
    for (const [fname] of suiteEntries) {
      const p = path.join(RES_DIR, fname);
      if (fs.existsSync(p)) {
        suites.push(JSON.parse(fs.readFileSync(p, 'utf-8')));
      }
    }
  } else {
    for (const [, run] of suiteEntries) {
      console.log(`\n=== Running ${run.name} ===`);
      suites.push(await run());
    }
  }

  const allCases = suites.flatMap((s) => s.cases);
  const leftoverQaTenants = countRemainingQaTenants();
  const aggregate = {
    startedAt,
    finishedAt: new Date().toISOString(),
    gitSha,
    totalScenarios: allCases.length,
    passed: allCases.filter((c) => c.status === 'PASSED').length,
    failed: allCases.filter((c) => c.status === 'FAILED').length,
    skipped: allCases.filter((c) => c.status === 'SKIPPED').length,
    blocked: allCases.filter((c) => c.status === 'BLOCKED').length,
    leftoverQaTenants,
    suites: suites.map((s) => ({
      suite: s.suite,
      total: s.total,
      passed: s.passed,
      failed: s.failed,
      skipped: s.skipped,
      blocked: s.blocked,
      elapsedMs: s.elapsedMs,
      benchmarks: s.benchmarks || undefined,
    })),
    cases: allCases,
  };

  fs.writeFileSync(path.join(RES_DIR, 'qa_summary.json'), JSON.stringify(aggregate, null, 2));
  console.log('\n=== AGGREGATE 180-SCENARIO QA SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        gitSha: aggregate.gitSha,
        totalScenarios: aggregate.totalScenarios,
        passed: aggregate.passed,
        failed: aggregate.failed,
        skipped: aggregate.skipped,
        blocked: aggregate.blocked,
        leftoverQaTenants: aggregate.leftoverQaTenants,
        suites: aggregate.suites,
      },
      null,
      2
    )
  );
  if (aggregate.failed > 0 || leftoverQaTenants !== 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('FATAL QA RUNNER ERROR:', err);
  process.exitCode = 1;
});
