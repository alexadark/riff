import { readdirSync } from 'node:fs';

const HOSTS = new URL('../hosts/install/', import.meta.url);

// Git calls this hook with the previous HEAD, the new HEAD and a branch flag, and no JSON payload. In a linked
// worktree each host integration brings in its untracked settings from the main checkout. It never fails the checkout.
export const raw = true;

export async function main(root) {
  for (const file of readdirSync(HOSTS).filter((name) => name.endsWith('.mjs')).sort()) {
    const name = file.replace(/\.mjs$/, '');
    try {
      const result = (await import(new URL(file, HOSTS))).shareWorktreeSettings?.(root);
      if (result === 'copied' || result === 'merged') process.stderr.write(`RIFF: ${name} settings ${result} from the main checkout.\n`);
    } catch (error) {
      process.stderr.write(`RIFF: could not bring ${name} settings from the main checkout into this worktree: ${error.message}\n`);
    }
  }
}
