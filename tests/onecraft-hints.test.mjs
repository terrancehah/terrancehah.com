/* Offline tests for playground/onecraft-hints.js: which relic the smith
   mumbles about, and how plainly.

   Run:  node tests/onecraft-hints.test.mjs   (from repo root)
*/

import assert from 'node:assert/strict';
import { visitHint, noteNear } from '../playground/onecraft-hints.js';

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.message}`); process.exitCode = 1; }
}

const relic = (k, n = 4) => ({ hints: Array.from({ length: n }, (_, i) => `${k}${i + 1}`) });
const MAP = { a: relic('a'), plain: {}, b: relic('b', 3), c: relic('c') };
const SINCE = 1000;
// n weapons forged after SINCE.
const made = (n) => Array.from({ length: n }, (_, i) => SINCE + 1 + i);

function visit(state, { relics = MAP, owned = [], n = 0, now = SINCE, old } = {}) {
	return visitHint(state, { relics, owned: (k) => owned.includes(k), created: made(n), now, old });
}
// The keys of several visits in a row.
function keys(state, count, opts) {
	const out = [];
	for (let i = 0; i < count; i++) { const v = visit(state, opts); state = v.state; out.push(v.key); }
	return out;
}
const only = { a: relic('a') };

test('rotates in map order, skipping relics with no hints', () => {
	assert.deepEqual(keys(undefined, 7), ['a', 'b', 'c', 'a', 'b', 'c', 'a']);
});
test('owned relics are left out', () => {
	assert.deepEqual(keys(undefined, 4, { owned: ['b'] }), ['a', 'c', 'a', 'c']);
});
test('a nearly drawn relic gets every other visit', () => {
	assert.deepEqual(keys(noteNear(undefined, 'c'), 5), ['c', 'a', 'c', 'b', 'c']);
});
test('a newer near miss replaces the older one', () => {
	const s = visit(noteNear(undefined, 'c')).state;
	assert.deepEqual(keys(noteNear(s, 'b'), 4), ['b', 'a', 'b', 'c']);
});
test('the near miss is cleared once crafted', () => {
	const v = visit(noteNear(undefined, 'c'), { owned: ['c'] });
	assert.equal(v.state.near, null);
	assert.equal(v.key, 'a');
});
test('the only relic left, nearly drawn, gets every visit', () => {
	assert.deepEqual(keys(noteNear(undefined, 'a'), 3, { relics: only }), ['a', 'a', 'a']);
});
test('lines unlock just at 2, 5 and 8 weapons', () => {
	const first = visit(undefined, { relics: only }).state;
	for (const [n, level] of [[0, 1], [1, 1], [2, 2], [4, 2], [5, 3], [7, 3], [8, 4], [30, 4]]) {
		assert.equal(visit(first, { relics: only, n }).lines.length, level, `${n} weapons`);
	}
});
test('time alone unlocks nothing', () => {
	const first = visit(undefined, { relics: only }).state;
	assert.equal(visit(first, { relics: only, now: SINCE + 30 * 864e5 }).lines.length, 1);
});
test('weapons made before the first hint do not count', () => {
	const v = visit(undefined, { relics: only, n: 9, now: SINCE + 100 });
	assert.deepEqual(v.lines, ['a1']);
});
test('a fifth line takes 3 more weapons', () => {
	const relics = { a: relic('a', 5) };
	const first = visit(undefined, { relics }).state;
	assert.equal(visit(first, { relics, n: 10 }).lines.length, 4);
	assert.equal(visit(first, { relics, n: 11 }).lines.length, 5);
});
test('melting weapons never locks a line again', () => {
	const first = visit(undefined, { relics: only }).state;
	const high = visit(first, { relics: only, n: 5 }).state;
	assert.equal(visit(high, { relics: only, n: 0 }).lines.length, 3);
});
test('a relic earns its lines while the visit is about another', () => {
	let s = visit(undefined).state; // a
	s = visit(s, { n: 5 }).state; // b
	assert.equal(s.relics.a.level, 3);
});
test('the newest line is last, so it is said first', () => {
	const first = visit(undefined, { relics: only }).state;
	assert.equal(visit(first, { relics: only, n: 2 }).lines.at(-1), 'a2');
});
test('the old { key, since } save keeps its progress', () => {
	const old = { key: 'a', since: SINCE };
	const v = visit(undefined, { relics: only, n: 5, now: SINCE + 500, old });
	assert.deepEqual(v.lines, ['a1', 'a2', 'a3']);
	assert.equal(v.state.relics.a.since, SINCE);
	assert.deepEqual(old, { key: 'a', since: SINCE });
});
test('the old save never overwrites newer state', () => {
	const s = visit(undefined, { relics: only, now: SINCE + 50 }).state;
	assert.equal(visit(s, { relics: only, old: { key: 'a', since: 1 } }).state.relics.a.since, SINCE + 50);
});
test('a migrated relic waits its turn behind unmentioned ones', () => {
	assert.equal(visit(undefined, { old: { key: 'a', since: SINCE } }).key, 'b');
});
test('everything crafted: he says nothing', () => {
	const v = visit(undefined, { owned: ['a', 'b', 'c'] });
	assert.equal(v.key, null);
	assert.deepEqual(v.lines, []);
});
test('a relic added later is mentioned next', () => {
	let s;
	for (let i = 0; i < 3; i++) s = visit(s).state;
	assert.equal(visit(s, { relics: { ...MAP, d: relic('d') } }).key, 'd');
});
test('the given state is not changed, and survives JSON', () => {
	const s = visit(undefined).state;
	const copy = JSON.stringify(s);
	visit(s, { n: 8 });
	noteNear(s, 'b');
	assert.equal(JSON.stringify(s), copy);
	assert.equal(visit(JSON.parse(copy)).key, 'b');
});

console.log(`${passed} hint tests passed`);
