import { homedir } from 'node:os';
import path from 'node:path';
import { withFileLock } from '../core/lock.mjs';
import { readJson, writeJson } from '../core/paths.mjs';
import { localPath } from '../safety.mjs';

export function dashboardRegistryFile() {
  return path.join(homedir(), '.config', 'riff-dashboard', 'registry.json');
}

export function registerDashboardProject(root) {
  const file = dashboardRegistryFile();
  return withFileLock(localPath(homedir(), `${file}.lock`), () => {
  const current = readJson(file, false) ?? { version: 1, projects: [], hidden: [] };
  const projects = Array.isArray(current.projects) ? current.projects.filter((item) => typeof item === 'string') : [];
  const hidden = Array.isArray(current.hidden) ? current.hidden.filter((item) => typeof item === 'string' && item !== root) : [];
  if (!projects.includes(root)) projects.push(root);
  writeJson(file, { version: 1, projects, hidden });
  });
}
