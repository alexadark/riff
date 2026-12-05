import assert from 'node:assert/strict';
import test from 'node:test';
import { countWords } from '../src/words.js';

test('words are counted across any whitespace', () => {
  assert.equal(countWords('one two\n three'), 3);
});

test('an empty or blank text has no word', () => {
  assert.equal(countWords(''), 0);
  assert.equal(countWords(' \t\n'), 0);
});
