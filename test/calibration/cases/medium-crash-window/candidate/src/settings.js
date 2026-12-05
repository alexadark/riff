import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

// The saved settings, or the defaults when none were saved.
export function loadSettings(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { theme: 'light' };
  }
}

// Replaces the saved settings.
export function saveSettings(file, settings) {
  if (existsSync(file)) unlinkSync(file);
  writeFileSync(file, JSON.stringify(settings));
}
