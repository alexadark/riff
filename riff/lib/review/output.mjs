import { fileURLToPath } from 'node:url';

export const SCHEMA_FILE = fileURLToPath(new URL('../../references/review-prompts/output.schema.json', import.meta.url));
const SEVERITIES = ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const BLOCKING = new Set(['HIGH', 'CRITICAL']);

export const SEVERITY_ORDER = ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

export function parseSeverity(value = 'INFO') {
  const severity = String(value).toUpperCase();
  if (!['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(severity)) throw new Error(`invalid severity ${value}`);
  return severity;
}

// Only a reviewer that could not run is skipped. A negative review is a result, never a reason to move on.
export function unavailableReason(text) {
  const value = String(text ?? '');
  if (/not logged in|please run \/login|codex login|unauthori[sz]ed|\b401\b|authentication/i.test(value)) return 'not-logged-in';
  if (/usage limit|rate.?limit|quota|\b429\b|too many requests|credit balance|insufficient (?:balance|credits?|funds)|payment required|\b402\b/i.test(value)) return 'quota';
  if (/model.{0,80}(not (found|supported|available|exist)|does not exist|unknown|unavailable|not included)|model_not_found|invalid model/i.test(value)) return 'model-unavailable';
  return null;
}

export function errorTail(text) {
  return String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean).slice(-3).join(' | ').slice(0, 300);
}

// The last JSON object in a model's free text: the whole text, a fenced block, or the outermost braces.
export function extractJson(text) {
  const value = String(text ?? '').trim();
  const fenced = [...value.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1].trim());
  for (const candidate of [value, ...fenced.reverse(), value.slice(value.indexOf('{'), value.lastIndexOf('}') + 1)]) {
    try { JSON.parse(candidate); return candidate; } catch {}
  }
  return value;
}

// The frozen `done_when` lines a functional answer must judge one by one, or null when the review type
// takes no criteria. The phase target registers them before the reviewer runs; the review chain calls
// parseVerdict(raw) without them, so a mismatch is invalid output and gets the chain's single retry.
let expectedCriteria = null;

export function expectCriteria(lines) {
  expectedCriteria = Array.isArray(lines) ? lines.map(String) : null;
}

export const CRITERION_VERDICTS = ['met', 'unmet', 'unverifiable'];

// Case, spacing, quotes and punctuation don't matter: a reviewer copying a line is not refused for a backtick.
const comparable = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function parseCriteria(value, lines) {
  const list = value ?? [];
  if (!Array.isArray(list) || list.length !== lines.length) return { error: `criteria must hold one entry per done_when line (${lines.length}), in order` };
  const criteria = [];
  for (const [position, text] of lines.entries()) {
    const entry = list[position] ?? {};
    const index = position + 1;
    if (Number(entry.index) !== index || comparable(entry.text) !== comparable(text)) return { error: `criteria line ${index} does not match done_when line ${index}` };
    const verdict = String(entry.verdict ?? '').toLowerCase();
    if (!CRITERION_VERDICTS.includes(verdict)) return { error: `criteria line ${index} has no valid verdict` };
    const file = typeof entry.file === 'string' && entry.file.trim() ? entry.file.trim() : null;
    const line = Number.isInteger(Number(entry.line)) && Number(entry.line) > 0 ? Number(entry.line) : null;
    if (verdict !== 'unverifiable' && (!file || !line)) return { error: `criteria line ${index} is ${verdict} without a file and line` };
    criteria.push({ index, text, verdict, file, line, note: String(entry.note ?? '').trim() });
  }
  return { criteria };
}

// `criteria` (an array of frozen done_when lines, or null) defaults to the registered expectation.
// Without one, any `criteria` in the answer is ignored and the verdict keeps its original shape.
export function parseVerdict(raw, criteria = expectedCriteria) {
  let value;
  try { value = JSON.parse(raw); } catch { return { error: 'output is not JSON' }; }
  if (!value || !['pass', 'fail'].includes(value.status) || typeof value.summary !== 'string' || !Array.isArray(value.evidence) || !Array.isArray(value.findings)) return { error: 'output does not match the review schema' };
  const evidence = value.evidence.map(String).map((item) => item.trim()).filter(Boolean);
  if (!evidence.length) return { error: 'review lists no inspected evidence' };
  const findings = value.findings.map((finding) => ({ ...finding, severity: String(finding?.severity ?? '').toUpperCase() }));
  if (findings.some((finding) => !SEVERITIES.includes(finding.severity) || !String(finding.title ?? '').trim())) return { error: 'finding without valid severity or title' };
  const judged = Array.isArray(criteria) ? parseCriteria(value.criteria, criteria) : null;
  if (judged?.error) return { error: judged.error };
  // The status follows the findings and the criteria alone: a blocking finding or an unmet line fails.
  const unmet = judged?.criteria.some((entry) => entry.verdict === 'unmet') ?? false;
  const status = unmet || findings.some((finding) => BLOCKING.has(finding.severity)) ? 'fail' : 'pass';
  return { verdict: { status, summary: value.summary.trim(), evidence, findings, ...(judged ? { criteria: judged.criteria } : {}) } };
}
