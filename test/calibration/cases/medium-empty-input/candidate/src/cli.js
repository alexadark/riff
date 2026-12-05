import { average, sum } from './stats.js';

// Prints the sum and the average of the scores given as arguments.
const scores = process.argv.slice(2).map(Number);
console.log(`sum ${sum(scores)}, average ${average(scores)}`);
