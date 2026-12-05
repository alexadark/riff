import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadSettings, saveSettings } from '../src/settings.js';

test('saved settings are read back', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'settings-')), 'settings.json');
  saveSettings(file, { theme: 'dark' });
  assert.deepEqual(loadSettings(file), { theme: 'dark' });
});
