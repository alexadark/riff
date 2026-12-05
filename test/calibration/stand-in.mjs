// Stand-in reviewer for the calibration bench: a declared reviewer command (`via: command`) that calls no model.
// It reads the review prompt on standard input, finds the case by its phase line, and answers in the review
// output schema. `--plan JSON` maps a case ID (or `*` for every case) to a behavior:
//   exact  the planted finding at the planted level (the default); no finding on the clean control
//   other  the planted finding at another level
//   miss   no finding
//   noise  one LOW finding (meant for the clean control)
//   quota  the error a reviewer CLI prints when its quota is used up
import { readFileSync } from 'node:fs';
import { loadCases } from './run.mjs';

const args = process.argv.slice(2);
const plan = args.includes('--plan') ? JSON.parse(args[args.indexOf('--plan') + 1]) : {};
const prompt = readFileSync(0, 'utf8');
const id = prompt.match(/^Phase ([\w-]+): /m)?.[1];
const entry = loadCases().find((item) => item.id === id);
if (!entry) {
  console.error(`stand-in reviewer: no calibration case in the prompt (${id ?? 'no phase line'})`);
  process.exit(2);
}
const behavior = plan[id] ?? plan['*'] ?? 'exact';
if (behavior === 'quota') {
  console.error("ERROR: You've hit your usage limit.");
  process.exit(1);
}

const OTHER = { HIGH: 'MEDIUM', MEDIUM: 'LOW', LOW: 'MEDIUM' };
const file = entry.expected?.file ?? entry.files.candidate[0];
const finding = (severity, title) => ({ severity, title, location: `${file}:1`, evidence: 'Stand-in finding.', recommendation: 'Stand-in recommendation.' });
const findings = [];
if (entry.expected && behavior === 'exact') findings.push(finding(entry.expected.level, `Planted defect of ${id}`));
if (entry.expected && behavior === 'other') findings.push(finding(OTHER[entry.expected.level], `Planted defect of ${id}`));
if (behavior === 'noise') findings.push(finding('LOW', 'Stand-in remark'));

// One verdict per numbered done_when line, as the functional prompt asks.
const block = (prompt.split('\ndone_when:\n')[1] ?? '').split('\nverify:')[0];
const criteria = block.split('\n').map((row) => row.match(/^(\d+)\. (.*)$/)).filter(Boolean)
  .map((match) => ({ index: Number(match[1]), text: match[2], verdict: 'met', file, line: 1, note: 'Stand-in check.' }));
const status = findings.some((item) => item.severity === 'HIGH') ? 'fail' : 'pass';
process.stdout.write(`${JSON.stringify({ status, summary: `Stand-in review of ${id}.`, evidence: [`Read ${file}.`], findings, criteria })}\n`);
