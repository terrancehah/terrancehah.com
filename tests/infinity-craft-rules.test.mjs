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
	const want = { snowmelt: 'frostbite', dragonOil: 'fiery', nightshade: 'venom', stormwater: 'storm' };
	for (const [liquid, trait] of Object.entries(want)) {
		const rng = R.makeRng(7);
		const n = {};
		for (let i = 0; i < 3000; i++) {
			const t = R.rollQuench(liquid, null, rng).trait;
			n[t] = (n[t] || 0) + 1;
		}
		const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0][0];
		assert.equal(top, trait, `${liquid} most often gave ${top}`);
		assert.ok(n[trait] / 3000 > 0.25);
	}
});

test('rarity is mostly common, sometimes legendary', () => {
	const rng = R.makeRng(3);
	const n = { common: 0, rare: 0, legendary: 0 };
	for (let i = 0; i < 4000; i++) n[R.rollQuench('snowmelt', null, rng).rarity]++;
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
	for (const e of r.log) assert.ok(R.describeEvent(e, ['You', 'Foe']).text.length > 0, JSON.stringify(e));
});

// ------------------------------------------------ materials and kit ---

import { PRESET_GRIP } from '../playground/infinity-craft-presets.js';
const swordWith = (colours, extra = {}) =>
	R.weaponFromOutline(PRESETS.sword.outline(), PRESET_GRIP, { type: 'sword', colours, ...extra });

test('every part\'s material changes the numbers, not just the head', () => {
	const base = swordWith({ head: 'iron', haft: 'iron', grip: 'iron' }).stats;
	const haft = swordWith({ head: 'iron', haft: 'gold', grip: 'iron' }).stats;
	const grip = swordWith({ head: 'iron', haft: 'iron', grip: 'oak' }).stats;
	assert.ok(haft.mass > base.mass && haft.speed < base.speed, 'a gold haft is heavier and slower');
	assert.ok(haft.magic > base.magic && haft.durability < base.durability, 'a gold haft is magical but soft');
	assert.ok(grip.speed > base.speed, 'an oak grip handles faster');
});

test('materials are distinct: each leads on something', () => {
	const st = Object.fromEntries(Object.keys(R.MATERIALS).map((m) => [m, swordWith({ head: m, haft: m, grip: m }).stats]));
	const best = (key, lo = false) => Object.entries(st).sort((a, b) => (lo ? a[1][key] - b[1][key] : b[1][key] - a[1][key]))[0][0];
	assert.equal(best('mass'), 'gold');
	assert.equal(best('speed'), 'oak');
	assert.equal(best('crit'), 'obsidian');
	assert.equal(best('magic'), 'gold');
	assert.equal(best('durability'), 'oak');
	assert.equal(best('durability', true), 'obsidian');
});

test('magic raises the odds of rare and legendary quenches', () => {
	const plain = R.quenchOdds('snowmelt', swordWith({ head: 'iron', haft: 'iron', grip: 'iron' }).stats);
	const gilded = R.quenchOdds('snowmelt', swordWith({ head: 'gold', haft: 'gold', grip: 'gold' }).stats);
	assert.ok(gilded.rarity.legendary > plain.rarity.legendary * 2);
	const sum = Object.values(plain.traits).reduce((a, b) => a + b, 0);
	assert.ok(Math.abs(sum - 1) < 1e-9);
});

test('material affinity nudges the trait odds', () => {
	const bone = R.quenchOdds('dragonOil', swordWith({ head: 'bone', haft: 'bone', grip: 'bone' }).stats);
	const iron = R.quenchOdds('dragonOil', swordWith({ head: 'iron', haft: 'iron', grip: 'iron' }).stats);
	assert.ok(bone.traits.frostbite > iron.traits.frostbite);
});

test('every trait, blessing and wielder explains itself with numbers', () => {
	for (const [k, t] of Object.entries(R.TRAITS)) assert.ok(R.describe(t.fx(1), 1).pros.length > 0, k);
	for (const [k, b] of Object.entries(R.BLESSINGS)) assert.ok(R.describe(b.fx).pros.length > 0, k);
	for (const [k, w] of Object.entries(R.WIELDERS)) {
		const d = R.describe(w.fx);
		assert.ok(d.pros.length > 0 && d.cons.length > 0, `${k} has pros and cons`);
	}
	assert.ok(R.describe(R.TRAITS.glass.fx(1)).cons.length > 0, 'glass edge has a cost');
});

test('blessing offers are three different blessings', () => {
	const rng = R.makeRng(4);
	for (let i = 0; i < 50; i++) assert.equal(new Set(R.offerBlessings(rng)).size, 3);
});

test('kit changes the fighter as described', () => {
	const plain = R.makeFighter(swordWith(R.DEFAULT_COLOURS), 0);
	assert.ok(R.makeFighter(swordWith(R.DEFAULT_COLOURS, { wielder: 'knight' }), 0).maxHp > plain.maxHp);
	assert.ok(R.makeFighter(swordWith(R.DEFAULT_COLOURS, { blessing: 'whetstone' }), 0).dmg > plain.dmg);
	assert.ok(R.makeFighter(swordWith(R.DEFAULT_COLOURS, { trait: 'swift' }), 0).windup < plain.windup);
	assert.ok(R.makeFighter(swordWith(R.DEFAULT_COLOURS, { trait: 'glass' }), 0).maxHp < plain.maxHp);
	const myst = R.traitFx(swordWith(R.DEFAULT_COLOURS, { trait: 'keen', wielder: 'mystic' }));
	assert.ok(myst.potency > 1, 'the mystic strengthens the trait');
	assert.ok(R.fightSummary(swordWith(R.DEFAULT_COLOURS)).dps > 0);
});

test('no material, wielder or trait wins far too often', () => {
	const rng = R.makeRng(11);
	const keys = Object.keys(PRESETS), mats = Object.keys(R.MATERIALS);
	const tally = {};
	const add = (k, win) => { (tally[k] ||= [0, 0]); tally[k][0] += win; tally[k][1]++; };
	const make = () => {
		const p = PRESETS[R.pick(keys, rng)];
		const colours = { head: R.pick(mats, rng), haft: R.pick(mats, rng), grip: R.pick(mats, rng) };
		const q = R.rollQuench(R.pick(Object.keys(R.LIQUIDS), rng), null, rng);
		return R.weaponFromOutline(p.outline(), PRESET_GRIP, {
			type: p.type, colours, trait: q.trait, rarity: q.rarity,
			blessing: R.pick(Object.keys(R.BLESSINGS), rng), wielder: R.pick(Object.keys(R.WIELDERS), rng),
		});
	};
	for (let i = 0; i < 1500; i++) {
		const A = make(), B = make();
		const r = R.simulate(A, B, i + 1);
		for (const [w, win] of [[A, +(r.winner === 0)], [B, +(r.winner === 1)]]) {
			add(`head ${w.colours.head}`, win);
			add(`wielder ${w.wielder}`, win);
			add(`trait ${w.trait}`, win);
		}
	}
	for (const [k, [w, n]] of Object.entries(tally)) assert.ok(w / n > 0.32 && w / n < 0.68, `${k} wins ${(w / n).toFixed(2)}`);
});

console.log(process.exitCode ? `${passed} passed, some failed` : `${passed} passed`);
