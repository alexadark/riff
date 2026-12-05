import { readFileSync } from 'node:fs';
import { listTasks } from './tasks.js';

// Prints every task of tasks.json, one title per line.
const tasks = JSON.parse(readFileSync('tasks.json', 'utf8'));
for (const task of listTasks(tasks)) console.log(task.title);
