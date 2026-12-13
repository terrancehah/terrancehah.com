/* Offline unit tests for playground/infinity-craft-rules.js: quench rolls,
   names, daily prompts and the scripted duel. Seeded RNG, no DOM.

   Run:  node tests/infinity-craft-rules.test.mjs   (from repo root)
*/

import assert from 'node:assert/strict';
import * as R from '../playground/infinity-craft-rules.js';
import { PRESETS } from '../playground/infinity-craft-presets.js';

let passed = 0;
function test(name, fn) {
	try {
		fn();
		passed++;
	} catch (err) {
		console.error(`✗ ${name}\n  ${err.message}`);
		process.exitCode = 1;
	}
}

test('seeded RNG is deterministic and in [0, 1)', () => {
	const a = R.makeRng(42), b = R.makeRng(42);
	for (let i = 0; i < 100; i++) {
		const x = a();
		assert.equal(x, b());
		assert.ok(x >= 0 && x < 1);
	}
});

test('each liquid biases its own trait', () => {
	const want = { snowmelt: 'frostbite', dragonOil: 'fiery', nightshade: 'venom' };
	for (const [liquid, trait] of Object.entries(want)) {
		const rng = R.makeRng(7);
		let hits = 0;
		for (let i = 0; i < 2000; i++) if (R.rollQuench(liquid, rng).trait === trait) hits++;
		assert.ok(hits / 2000 > 0.4, `${liquid} gave ${trait} ${hits / 20}%`);
	}
});

test('rarity is mostly common, sometimes legendary', () => {
	const rng = R.makeRng(3);
	const n = { common: 0, rare: 0, legendary: 0 };
	for (let i = 0; i < 4000; i++) n[R.rollQuench('snowmelt', rng).rarity]++;
	assert.ok(n.common > n.rare && n.rare > n.legendary && n.legendary > 0);
});

test('random names are non-empty for every type and trait', () => {
	const rng = R.makeRng(5);
	for (const type of Object.keys(PRESETS).concat(['scythe', 'staff']))
		for (const trait of Object.keys(R.TRAITS)) assert.ok(R.randomName(type, trait, rng).length > 3);
});

test('daily prompt is stable within a day and changes across days', () => {
	const d1 = new Date(2026, 11, 14, 8), d2 = new Date(2026, 11, 14, 23), d3 = new Date(2026, 11, 15, 8);
	assert.equal(R.dailyPrompt(d1), R.dailyPrompt(d2));
	assert.notEqual(R.dailyPrompt(d1), R.dailyPrompt(d3));
});

test('preset opponents build through the shape pipeline', () => {
	for (const key of Object.keys(PRESETS)) {
		const w = R.presetWeapon(key, R.makeRng(1));
		assert.equal(w.type, PRESETS[key].type);
		assert.ok(w.stats.mass > 0 && w.stats.reach > 0.5 && w.stats.speed > 0);
	}
});

test('fights end, mostly in 20–40 s, and nobody dominates', () => {
	const keys = Object.keys(PRESETS);
	const times = [];
	const wins = Object.fromEntries(keys.map((k) => [k, 0]));
	const games = { ...wins };
	for (let seed = 1; seed <= 24; seed++)
		for (const a of keys)
			for (const b of keys) {
				const rng = R.makeRng(seed * 31 + a.length * 7 + b.length);
				const r = R.simulate(R.presetWeapon(a, rng), R.presetWeapon(b, rng), seed);
				times.push(r.time);
				games[a]++; games[b]++;
				wins[r.winner ? b : a]++;
			}
	times.sort((x, y) => x - y);
	const median = times[times.length >> 1];
	assert.ok(median >= 20 && median <= 40, `median ${median.toFixed(1)} s`);
	assert.ok(times[times.length - 1] <= 120);
	for (const k of keys) assert.ok(wins[k] / games[k] > 0.3 && wins[k] / games[k] < 0.7, `${k} wins ${(wins[k] / games[k]).toFixed(2)}`);
});

test('frostbite freezes after three stacks; venom caps at three', () => {
	const base = R.presetWeapon('sword', R.makeRng(1));
	const frost = { ...base, trait: 'frostbite' }, venom = { ...base, trait: 'venom' };
	const r1 = R.simulate(frost, { ...base, trait: 'keen' }, 9);
	assert.ok(r1.log.some((e) => e.kind === 'status' && e.status === 'frozen'));
	const r2 = R.simulate(venom, { ...base, trait: 'keen' }, 9);
	const stacks = r2.log.filter((e) => e.status === 'poisoned').map((e) => e.stacks);
	assert.ok(Math.max(...stacks) === 3);
});

test('heavy staggers, fiery burns, lucky crits more', () => {
	const base = R.presetWeapon('blunt', R.makeRng(2));
	const foe = { ...base, trait: 'keen' };
	assert.ok(R.simulate({ ...base, trait: 'heavy' }, foe, 4).log.some((e) => e.status === 'staggered'));
	assert.ok(R.simulate({ ...base, trait: 'fiery' }, foe, 4).log.some((e) => e.status === 'burning'));
	let lucky = 0, plain = 0;
	for (let s = 1; s <= 30; s++) {
		lucky += R.simulate({ ...base, trait: 'lucky', rarity: 'legendary' }, foe, s).log.filter((e) => e.kind === 'hit' && e.by === 0 && e.crit).length;
		plain += R.simulate({ ...base, trait: 'keen' }, foe, s).log.filter((e) => e.kind === 'hit' && e.by === 0 && e.crit).length;
	}
	assert.ok(lucky > plain * 1.5, `lucky ${lucky} vs ${plain}`);
});

test('fights are replayable from a seed', () => {
	const a = R.presetWeapon('axe', R.makeRng(1)), b = R.presetWeapon('spear', R.makeRng(2));
	const r1 = R.simulate(a, b, 77), r2 = R.simulate(a, b, 77);
	assert.equal(r1.winner, r2.winner);
	assert.equal(r1.time, r2.time);
});

test('every event has a log line', () => {
	const r = R.simulate(R.presetWeapon('sword', R.makeRng(1)), R.presetWeapon('oddity', R.makeRng(1)), 5);
	for (const e of r.log) assert.ok(R.describeEvent(e, ['You', 'Foe']).length > 0, JSON.stringify(e));
});

console.log(process.exitCode ? `${passed} passed, some failed` : `${passed} passed`);
