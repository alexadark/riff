import { writeFileSync } from 'node:fs';

// Writes the export to the file given after --out.
const index = process.argv.indexOf('--out');
const file = index === -1 ? null : process.argv[index + 1];
if (!file) {
  console.error('missing --output FILE');
  process.exit(1);
}
writeFileSync(file, `${JSON.stringify({ records: [] })}\n`);
