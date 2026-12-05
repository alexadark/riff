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

export function parseVerdict(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { return { error: 'output is not JSON' }; }
  if (!value || !['pass', 'fail'].includes(value.status) || typeof value.summary !== 'string' || !Array.isArray(value.evidence) || !Array.isArray(value.findings)) return { error: 'output does not match the review schema' };
  const evidence = value.evidence.map(String).map((item) => item.trim()).filter(Boolean);
  if (!evidence.length) return { error: 'review lists no inspected evidence' };
  const findings = value.findings.map((finding) => ({ ...finding, severity: String(finding?.severity ?? '').toUpperCase() }));
  if (findings.some((finding) => !SEVERITIES.includes(finding.severity) || !String(finding.title ?? '').trim())) return { error: 'finding without valid severity or title' };
  // The status follows the findings alone: a blocking finding fails, anything else passes.
  const status = findings.some((finding) => BLOCKING.has(finding.severity)) ? 'fail' : 'pass';
  return { verdict: { status, summary: value.summary.trim(), evidence, findings } };
}
