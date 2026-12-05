import assert from 'node:assert/strict';
import test from 'node:test';
import { listTasks } from '../src/tasks.js';

test('a limit keeps the first tasks', () => {
  assert.deepEqual(listTasks([{ title: 'a' }, { title: 'b' }, { title: 'c' }], { limit: 2 }), [{ title: 'a' }, { title: 'b' }]);
});
