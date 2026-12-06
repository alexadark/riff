import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { run } from './core/cli.mjs';
import { STATE_DIR, stateDirFor } from './core/paths.mjs';
import { OLD_STATE_DIR } from './install/migrate.mjs';

export function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

export function localPath(root, value) {
  // After migration the old state name is only a compatibility link; write through the real directory.
  if (typeof value === 'string' && stateDirFor(root) === STATE_DIR) {
    const relative = path.relative(root, path.resolve(root, value));
    if (relative === OLD_STATE_DIR || relative.startsWith(`${OLD_STATE_DIR}${path.sep}`)) value = STATE_DIR + relative.slice(OLD_STATE_DIR.length);
  }
  const target = path.resolve(root, value);
  if (!inside(root, target)) throw new Error(`path escapes project: ${value}`);
  let current = root;
  for (const part of path.relative(root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { if (lstatSync(current).isSymbolicLink()) throw new Error(`symlink is not a writable evidence boundary: ${current}`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return target;
}

export function phaseId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new Error(`invalid phase id: ${id}`);
  return id;
}

export const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\b(?:sk|rk|pk)-(?:live|prod)-[A-Za-z0-9_-]{16,}\b/,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/,
  /\bsk-proj-[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
];

export function scanFile(file, text) {
  if (text === undefined) {
    try { text = readFileSync(file, 'utf8'); } catch { return []; }
  }
  const relative = path.basename(file);
  const findings = [];
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) findings.push({ kind: 'secret', severity: 'HIGH', summary: `A likely production secret is present in ${relative}.` });
  if (/migrations?|\.sql$/i.test(file) && /\b(?:DROP\s+(?:TABLE|COLUMN|SCHEMA)|TRUNCATE|DELETE\s+FROM)\b/i.test(text)) findings.push({ kind: 'destructive_migration', severity: 'HIGH', summary: `A destructive database operation is present in ${relative}.` });
  const isTest = /\.(?:test|spec)\.[^.]+$|(?:^|[\\/])__tests__[\\/]/i.test(file);
  const isRoute = !isTest && /(?:route|api|handler|controller)/i.test(file) && /\.(?:[cm]?[jt]sx?|py|go|rs)$/.test(file);
  if (isRoute && /(?:GET|POST|PUT|PATCH|DELETE|handler|router)/.test(text) && !/(?:auth|session|currentUser|userId|public|anonymous)/i.test(text)) findings.push({ kind: 'route_auth', severity: 'MEDIUM', summary: `${relative} looks like a route without an explicit authentication decision.` });
  if (isRoute && /(?:params\.|searchParams|req\.query|request\.json|req\.body)/.test(text) && /(?:findUnique|findFirst|select|where)/.test(text) && !/(?:userId|ownerId|tenantId|session\.user|currentUser)/.test(text)) findings.push({ kind: 'idor', severity: 'MEDIUM', summary: `${relative} uses an external identifier without visible user or tenant scoping.` });
  if (isRoute && /(?:request\.json|formData|req\.body|JSON\.parse)/.test(text) && !/(?:safeParse|\.parse\(|validate\(|Joi\.|valibot|typebox)/.test(text)) findings.push({ kind: 'input_validation', severity: 'MEDIUM', summary: `${relative} reads user input without visible schema validation.` });
  if (/(?:\/\/|#|\/\*)\s*TODO\b/.test(text) && !/(?:TODO[^\n]*(?:#[0-9]+|[A-Z]+-[0-9]+|seed\(|\.md))/i.test(text)) findings.push({ kind: 'todo_without_reference', severity: 'LOW', summary: `${relative} contains a TODO without an issue or artifact reference.` });
  return findings;
}

export function orphanFinding(root, file) {
  const relative = path.relative(root, file).replaceAll(path.sep, '/');
  const base = path.basename(file);
  if (!/\.(?:[cm]?[jt]sx?)$/.test(file)) return null;
  // Phase evidence and diagnostic scripts are run directly, not application modules.
  if (['.planning', STATE_DIR, OLD_STATE_DIR, '.uxtest'].some((folder) => relative.startsWith(`${folder}/`))) return null;
  if (/(?:^|\/)(?:index|routes?|pages?|app|scripts?|migrations?|seeds?|fixtures?|__tests__)(?:\/|\.)|\.(?:test|spec|config|d)\./i.test(relative)) return null;
  let added = false;
  try { added = /^(?:\?\?|A | A)/.test(run('git', ['status', '--short', '--', relative], { cwd: root })); } catch { /* advisory */ }
  if (!added) return null;
  const moduleName = base.replace(/\.[^.]+$/, '');
  try {
    const references = run('git', ['grep', '-l', '-F', moduleName, '--', '*.js', '*.jsx', '*.ts', '*.tsx', '*.mjs', '*.cjs', '*.mts', '*.cts'], { cwd: root })
      .split('\n').filter((entry) => entry && entry !== relative);
    if (references.length) return null;
  } catch { /* no references */ }
  return { kind: 'orphan_file', severity: 'LOW', summary: `${base} is newly added but is not visibly imported or routed.` };
}

export function plainFinding(finding) {
  if (finding.kind === 'environment_file') return { ...finding, what_could_happen: 'Private environment configuration could be committed even when its credentials are not recognized.', affected: 'The services configured by this file.', recommended_fix: 'Unstage the environment file and commit only a sanitized .env.example template.', decision_reason: 'RIFF stops because private environment files must stay out of Git.' };
  if (finding.kind === 'secret') return { ...finding, what_could_happen: 'Someone could use the exposed credential to access a service.', affected: 'The service account and any data it can reach.', recommended_fix: 'Remove and rotate the credential, then use an approved secret store.', decision_reason: 'RIFF stops because the credential pattern is high confidence.' };
  if (finding.kind === 'destructive_migration') return { ...finding, what_could_happen: 'The migration could permanently delete production data.', affected: 'Users whose records are stored in the changed tables.', recommended_fix: 'Use a reviewed expand-and-contract migration or obtain explicit destructive approval.', decision_reason: 'RIFF stops because the destructive SQL is explicit.' };
  if (finding.kind === 'orphan_file') return { ...finding, what_could_happen: 'The new code may never run because nothing connects it to the application.', affected: 'Users expecting the new behavior.', recommended_fix: 'Wire the file into an entry point or remove it if it is unnecessary.', decision_reason: 'RIFF continues because framework routing can make this heuristic incomplete.' };
  if (finding.kind === 'todo_without_reference') return { ...finding, what_could_happen: 'Required follow-up work may be forgotten.', affected: 'The feature or users relying on the unfinished path.', recommended_fix: 'Link the TODO to an issue or durable RIFF artifact.', decision_reason: 'RIFF continues because the TODO does not itself prove unsafe behavior.' };
  return { ...finding, what_could_happen: 'A user may reach data or behavior that was not intended for them.', affected: 'Users and data handled by this boundary.', recommended_fix: 'Review the changed boundary and add the missing explicit control if the warning is valid.', decision_reason: 'RIFF continues because this is a heuristic warning that needs fresh human-readable review.' };
}
