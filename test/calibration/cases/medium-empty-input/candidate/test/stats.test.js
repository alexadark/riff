import assert from 'node:assert/strict';
import test from 'node:test';
import { average } from '../src/stats.js';

test('the average of 2 and 4 is 3', () => {
  assert.equal(average([2, 4]), 3);
});
