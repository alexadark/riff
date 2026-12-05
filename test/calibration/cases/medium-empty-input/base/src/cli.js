import { sum } from './stats.js';

// Prints the sum of the scores given as arguments.
const scores = process.argv.slice(2).map(Number);
console.log(`sum ${sum(scores)}`);
