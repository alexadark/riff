import assert from 'node:assert/strict';
import test from 'node:test';
import { greet } from '../src/greet.js';

test('the greeting capitalizes the name', () => {
  assert.equal(greet({ name: 'sam' }), 'Hello, Sam!');
});
