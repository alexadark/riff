// Stands between RIFF and a reviewer CLI during `node test/e2e/real-run.mjs`, so RIFF itself stays unchanged.
// Before each model call it reads what the run spent and called so far and refuses the call past either limit,
// without starting the CLI. It then runs the real CLI with the credentials location of the caller (the real run
// gives RIFF a scratch home), passes its output through, and appends the cost the CLI reports, when it reports
// one (`total_cost_usd` in a JSON object of its output or error stream), to a ledger.
//
// Usage, from the shim real-run.mjs writes: node budget-probe.mjs CONFIG_FILE ARGS...
// CONFIG_FILE: { real, maxUsd, maxCalls, costs, calls, env }
//   real      the CLI to run          maxUsd, maxCalls   the limits of the whole run
//   costs     ledger, one amount per line                calls   one JSON line per call, written here
//   env       variables restored for the CLI (its home and credentials location)
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const [configFile, ...args] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configFile, 'utf8'));
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
// A version or login check calls no model.
const modelCall = !['--version', 'login'].includes(args[0]);

const spent = (file) => lines(file).map(Number).filter(Number.isFinite).reduce((sum, amount) => sum + amount, 0);

// The last number named total_cost_usd in the JSON objects of a text, one object or one per line.
function reportedCost(text) {
  const objects = [];
  for (const candidate of [text, ...String(text).split('\n')]) {
    try { objects.push(JSON.parse(candidate)); } catch { /* not JSON */ }
  }
  const amounts = objects.map((object) => object?.total_cost_usd).filter((amount) => typeof amount === 'number' && Number.isFinite(amount));
  return amounts.length ? amounts.at(-1) : null;
}

function refuse(reason) {
  appendFileSync(config.calls, `${JSON.stringify({ at: new Date().toISOString(), refused: reason })}\n`);
  process.stderr.write(`real run: ${reason}\n`);
  process.exit(1);
}

if (modelCall) {
  const made = lines(config.calls).filter((line) => !JSON.parse(line).refused).length;
  if (made >= config.maxCalls) refuse(`call limit reached (${made} of ${config.maxCalls} model calls)`);
  const total = spent(config.costs);
  if (total >= config.maxUsd) refuse(`spending limit reached (${total.toFixed(4)} of ${config.maxUsd} USD)`);
}
const result = spawnSync(config.real, args, {
  input: modelCall ? readFileSync(0) : undefined,
  stdio: [modelCall ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  env: { ...process.env, ...config.env },
  maxBuffer: 64 * 1024 * 1024,
});
if (result.error) {
  process.stderr.write(`${result.error.code === 'ENOENT' ? 'command not found' : result.error.message}: ${config.real}\n`);
  process.exit(127);
}
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
if (modelCall) {
  const cost = reportedCost(`${result.stdout}\n${result.stderr}`);
  if (cost !== null) appendFileSync(config.costs, `${cost}\n`);
  const tail = `${result.stdout}\n${result.stderr}`.split('\n').map((line) => line.trim()).filter(Boolean).slice(-5).join(' | ').slice(-600);
  appendFileSync(config.calls, `${JSON.stringify({ at: new Date().toISOString(), status: result.status, cost, tail })}\n`);
}
process.exit(result.status ?? 1);
