// Unit tests for js/core/log-overlap.js (node --test test/log-overlap.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { newFrom } from '../js/core/log-overlap.js';

const L = (...n) => n.map((i) => `line ${i}`);
const is = (got, start, reset = false) => assert.deepEqual(got, { start, reset });

test('nothing shown yet: everything is new', () => is(newFrom([], L(1, 2, 3)), 0));
test('nothing new', () => is(newFrom(L(1, 2, 3), L(1, 2, 3)), 3));
test('two new lines after the shown ones', () => is(newFrom(L(1, 2, 3), L(1, 2, 3, 4, 5)), 3));
test('window starts before the shown lines', () => is(newFrom(L(5, 6), L(3, 4, 5, 6, 7)), 4));
test('new lines repeat the last three shown: the earliest full match', () =>
  is(newFrom(['a', 'b', 'c', 'x', 'y', 'z'], ['a', 'b', 'c', 'x', 'y', 'z', 'x', 'y', 'z']), 6));
test('all lines the same: the earliest full match', () => is(newFrom(['x', 'x', 'x'], ['x', 'x', 'x', 'x', 'x']), 3));
test('window starts inside the shown lines: the largest overlap', () => is(newFrom(L(1, 2, 3, 4, 5), L(3, 4, 5, 6)), 3));
test('window starts inside, nothing new', () => is(newFrom(L(1, 2, 3, 4, 5), L(4, 5)), 2));
test('no overlap at all: reset, show the whole window', () => is(newFrom(L(1, 2, 3), L(7, 8, 9)), 0, true));
test('empty window: nothing to add, no reset', () => is(newFrom(L(1, 2), []), 0));
test('only the last 50 shown lines are used as context', () => {
  const have = Array.from({ length: 80 }, (_, i) => `l${i}`);
  is(newFrom(have, [...have.slice(30), 'new']), 50);
});
test('does not change its arguments', () => {
  const have = L(1, 2, 3); const fresh = L(1, 2, 3, 4);
  newFrom(have, fresh);
  assert.deepEqual(have, L(1, 2, 3)); assert.deepEqual(fresh, L(1, 2, 3, 4));
});
