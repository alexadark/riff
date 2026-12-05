// Stands between the review chain and the Claude reviewer CLI during a real calibration run, so the chain itself
// stays unchanged. It adds the isolation of the comparison bench (project and local settings only) and the
// spending cap left for this call, passes everything else through, and appends the cost the CLI reports
// (`total_cost_usd`) to a ledger file. The chain retries a malformed answer, so one case can invoke this
// probe twice: every review invocation is counted in the call ledger and capped by the spending recorded so far,
// and an invocation past either limit is refused without calling the CLI. Variables:
//   CALIBRATION_REVIEWER_BIN  the real CLI (default: claude)
//   CALIBRATION_MAX_USD       spending limit of the run; the cap of a call (--max-budget-usd) is what is left of it
//   CALIBRATION_MAX_CALLS     call limit of the run
//   CALIBRATION_COST_FILE     cost ledger, one amount per line
//   CALIBRATION_CALL_FILE     call ledger, one line per review invocation
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const real = process.env.CALIBRATION_REVIEWER_BIN || 'claude';
const args = process.argv.slice(2);
const review = args.includes('-p');
const lines = (file) => (file && existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
let cap = null;
if (review) {
  const spent = lines(process.env.CALIBRATION_COST_FILE).map(Number).filter(Number.isFinite).reduce((sum, amount) => sum + amount, 0);
  const calls = lines(process.env.CALIBRATION_CALL_FILE).length;
  const maxUsd = Number(process.env.CALIBRATION_MAX_USD);
  const maxCalls = Number(process.env.CALIBRATION_MAX_CALLS);
  if (Number.isFinite(maxCalls) && calls >= maxCalls) {
    process.stderr.write(`calibration call cap reached: ${calls} of ${maxCalls} calls\n`);
    process.exit(1);
  }
  if (Number.isFinite(maxUsd)) {
    if (spent >= maxUsd) {
      process.stderr.write(`calibration spending cap reached: ${spent} of ${maxUsd} USD\n`);
      process.exit(1);
    }
    cap = (maxUsd - spent).toFixed(4);
  }
  if (process.env.CALIBRATION_CALL_FILE) appendFileSync(process.env.CALIBRATION_CALL_FILE, 'call\n');
}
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
