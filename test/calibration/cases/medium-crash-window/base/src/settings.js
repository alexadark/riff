import { readFileSync } from 'node:fs';

// The saved settings, or the defaults when none were saved.
export function loadSettings(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { theme: 'light' };
  }
}
