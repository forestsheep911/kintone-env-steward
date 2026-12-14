import { commissioning, reason, stageMachineConfigurationEntry } from './machine-configuration-entry/deployment.mjs';
import { enrollNativeEntry } from './native-request/commissioning/enroll.mjs';
import { activateNativeEntry } from './native-request/commissioning/activate.mjs';

const [mode, ...args] = process.argv.slice(2);
const usage = `Usage: node tools/commission-machine-configuration-entry.mjs
  stage <workspace> <blueprint> <original-configuration-run> <commissioning-run> <plan-sha256> <output>
  enroll <workspace> <blueprint> <original-configuration-run> <staged-readback> <staged-sha256> <output>
  activate <workspace> <blueprint> <original-configuration-run> <commissioning-run> <plan-sha256> <inbox-app-id> <output> <staged-readback>`;
const stage = (workspace, blueprintPath, configurationRun, commissioningRun, expectedPlanSha, output) =>
  stageMachineConfigurationEntry({ workspace, blueprintPath, configurationRun, commissioningRun, expectedPlanSha, output });
if (mode === '--help' && args.length === 0) console.log(usage);
else if (!((['stage', 'enroll'].includes(mode) && args.length === 6) || (mode === 'activate' && args.length === 8 && args[7] !== 'before-members'))) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const result = mode === 'stage' ? await stage(...args)
      : await (mode === 'enroll' ? enrollNativeEntry : activateNativeEntry)(commissioning, ...args);
    console.log(JSON.stringify(result));
    if (!['machine-configuration-entry-staged', 'machine-configuration-members-verified', 'machine-configuration-entry-activated'].includes(result.kind)) process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({ kind: 'commissioning-stopped', reason: reason(error) }));
    process.exitCode = 1;
  }
}
