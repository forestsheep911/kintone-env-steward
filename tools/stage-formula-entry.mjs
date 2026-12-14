import { reason, stageFormulaEntry } from './formula-entry/deployment.mjs';

const usage = 'Usage: node tools/stage-formula-entry.mjs <workspace> <blueprint> <original-configuration-run> <commissioning-run> <plan-sha256> <output>';
if (process.argv.length === 3 && process.argv[2] === '--help') {
  console.log(usage);
} else if (process.argv.length !== 8) {
  console.error(usage);
  process.exitCode = 2;
} else {
  const [workspace, blueprintPath, configurationRun, commissioningRun, expectedPlanSha, output] = process.argv.slice(2);
  try {
    const result = await stageFormulaEntry({ workspace, blueprintPath, configurationRun, commissioningRun, expectedPlanSha, output });
    console.log(JSON.stringify(result));
    if (result.kind !== 'formula-entry-staged') process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({ kind: 'staging-refused', reason: reason(error) }));
    process.exitCode = 1;
  }
}
