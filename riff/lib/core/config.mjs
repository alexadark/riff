import { pathsFor, readJson } from './paths.mjs';

export const AUTONOMY_MODES = new Set(['loop', 'guided']);

export const DEFAULT_VALIDATION_TIMEOUT_SECONDS = 60;

// wave validate --run stops the command after 60 s unless --timeout-seconds or validation.runTimeoutSeconds says otherwise.
export function validationTimeoutSeconds(root, options) {
  if (options.timeout_seconds !== undefined) {
    const value = Number(options.timeout_seconds);
    if (!(value > 0)) throw new Error('--timeout-seconds must be a positive number');
    return value;
  }
  const configured = Number(readJson(pathsFor(root).config, false)?.validation?.runTimeoutSeconds);
  return configured > 0 ? configured : DEFAULT_VALIDATION_TIMEOUT_SECONDS;
}

export function autonomyMode(root) {
  const autonomy = readJson(pathsFor(root).config, false)?.preferences?.autonomy ?? 'loop';
  if (!AUTONOMY_MODES.has(autonomy)) throw new Error(`unsupported autonomy mode ${autonomy}`);
  return autonomy;
}
