// Stands between the review chain and the Claude reviewer CLI during a real calibration run, so the chain itself
// stays unchanged. It adds the isolation of the comparison bench (project and local settings only) and the
// spending cap left for this call, passes everything else through, and appends the cost the CLI reports
// (`total_cost_usd`) to a ledger file. Variables:
//   CALIBRATION_REVIEWER_BIN  the real CLI (default: claude)
//   CALIBRATION_CALL_CAP_USD  cap for this call, passed as --max-budget-usd
//   CALIBRATION_COST_FILE     ledger, one amount per line
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const real = process.env.CALIBRATION_REVIEWER_BIN || 'claude';
const args = process.argv.slice(2);
const review = args.includes('-p');
const cap = process.env.CALIBRATION_CALL_CAP_USD;
const extra = review ? ['--setting-sources', 'project,local', ...(cap ? ['--max-budget-usd', cap] : [])] : [];
const result = spawnSync(real, [...args, ...extra], { input: review ? readFileSync(0) : undefined, stdio: [review ? 'pipe' : 'ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
if (result.error) {
  process.stderr.write(`${result.error.code === 'ENOENT' ? 'command not found' : result.error.message}: ${real}\n`);
  process.exit(127);
}
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
if (review && process.env.CALIBRATION_COST_FILE) {
  let cost = null;
  try { cost = JSON.parse(String(result.stdout)).total_cost_usd; } catch { /* no JSON: no cost */ }
  if (typeof cost === 'number' && Number.isFinite(cost)) appendFileSync(process.env.CALIBRATION_COST_FILE, `${cost}\n`);
}
process.exit(result.status ?? 1);
