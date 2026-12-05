import { AUTONOMY_MODES } from '../core/config.mjs';
import { readJson } from '../core/paths.mjs';

export const order = 10;

export function check(context) {
  const { files, add } = context;
  try {
    const config = context.config = readJson(files.config);
    if (config.version !== 1) throw new Error('unsupported version');
    const autonomy = config.preferences?.autonomy ?? 'loop';
    if (!AUTONOMY_MODES.has(autonomy)) throw new Error(`unsupported autonomy mode ${autonomy}`);
    add('ok', 'configuration', `schema version 1, autonomy=${autonomy}`);
  }
  catch (error) { add('error', 'configuration', error.message); }
}
