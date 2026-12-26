/* Offline tests for playground/onecraft-summary.js.
   Run:  node tests/onecraft-summary.test.mjs   (from repo root) */

import assert from 'node:assert/strict';
import { finishOf, fightSummary, SUMMARY, SUMMARY_TAIL } from '../playground/onecraft-summary.js';
import * as R from '../playground/onecraft-rules.js';
import { existsSync } from 'node:fs';
import { QUENCH_SCENES } from '../playground/onecraft-icons.js';
import { PRESETS } from '../playground/onecraft-presets.js';

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.message}`); process.exitCode = 1; }
}

const mk = (o = {}) => ({ f: [{ hp: 60, maxHp: 100 }, { hp: 0, maxHp: 100 }], time: 20, winner: 0, over: true, events: [], ...o });
const T = 20;
const ko = (extra = {}) => ({ kind: 'ko', winner: 0, time: T, ...extra });
const hit = (extra = {}) => ({ kind: 'hit', by: 0, dmg: 10, time: T, ...extra });
const st = (on, status, time = T) => ({ kind: 'status', on, status, time });

test('finishOf: ultimate beats signature beats crit', () => {
	assert.equal(finishOf(mk(), [hit({ sig: 'Sweep', cin: true }), ko()]).main, 'ultimate');
	assert.equal(finishOf(mk(), [hit({ sig: 'Sweep' }), ko()]).main, 'signature');
	assert.equal(finishOf(mk(), [hit({ crit: true }), ko()]).main, 'crit');
});
test('finishOf: heavy blow', () => {
	assert.equal(finishOf(mk(), [hit({ dmg: 40 }), ko()]).main, 'heavy');
});
test('finishOf: statuses', () => {
	assert.equal(finishOf(mk(), [st(0, 'thorns'), ko()]).main, 'thorns');
	assert.equal(finishOf(mk(), [st(1, 'struck by lightning'), ko()]).main, 'lightning');
	assert.equal(finishOf(mk(), [st(1, 'burning', 10), ko()]).main, 'burn');
	assert.equal(finishOf(mk(), [st(1, 'poisoned', 10), ko()]).main, 'poison');
	assert.equal(finishOf(mk(), [st(1, 'frozen', T - 0.5), hit(), ko()]).main, 'frozen');
	assert.equal(finishOf(mk(), [st(1, 'staggered', T - 0.3), hit(), ko()]).main, 'stagger');
	assert.equal(finishOf(mk(), [st(1, 'cracked', 5), hit(), ko()]).main, 'broke');
});
test('finishOf: counter and parry', () => {
	assert.equal(finishOf(mk(), [hit({ counter: true }), ko()]).main, 'counter');
	assert.equal(finishOf(mk(), [{ kind: 'parry', by: 1, on: 0, time: T - 1 }, hit(), ko()]).main, 'counter');
});
test('finishOf: timeout and state flags', () => {
	assert.equal(finishOf(mk(), [ko({ timeout: true })]).main, 'timeout');
	assert.equal(finishOf(mk({ f: [{ hp: 95, maxHp: 100 }, { hp: 0, maxHp: 100 }] }), [hit(), ko()]).main, 'flawless');
	assert.equal(finishOf(mk({ f: [{ hp: 10, maxHp: 100 }, { hp: 0, maxHp: 100 }] }), [hit(), ko()]).main, 'close');
	assert.equal(finishOf(mk({ time: 5 }), [hit(), ko()]).main, 'quick');
	assert.equal(finishOf(mk({ time: 60 }), [hit(), ko()]).main, 'long');
	assert.equal(finishOf(mk(), [hit(), ko()]).main, 'hit');
});
test('finishOf: flags kept alongside main; loser side', () => {
	const r = finishOf(mk({ time: 5 }), [hit({ crit: true }), ko()]);
	assert.equal(r.main, 'crit');
	assert.ok(r.flags.includes('quick'));
	// foe wins: its ultimate is the cause
	const lost = mk({ winner: 1, f: [{ hp: 0, maxHp: 100 }, { hp: 50, maxHp: 100 }] });
	assert.equal(finishOf(lost, [{ kind: 'hit', by: 1, dmg: 9, sig: 'x', cin: true, time: T }, { kind: 'ko', winner: 1, time: T }]).main, 'ultimate');
});
test('finishOf: real simulated fights always return a known finish', () => {
	const rng = R.makeRng(9);
	const keys = Object.keys(PRESETS);
	const seen = new Set();
	for (let seed = 1; seed <= 40; seed++) {
		const a = R.presetWeapon(keys[seed % keys.length], rng);
		const b = R.presetWeapon(keys[(seed * 3 + 1) % keys.length], rng);
		const s = R.createFight(a, b, seed);
		const log = [];
		let n = 0;
		while (!s.over && n++ < 20000) log.push(...R.stepFight(s, 1 / 30));
		assert.ok(s.over, 'fight finished');
		const r = finishOf(s, log);
		assert.ok(SUMMARY[r.main], `unknown finish ${r.main}`);
		seen.add(r.main);
		const out = fightSummary({ weapon: 'A', foeWeapon: 'B', time: s.time, hp: s.f[s.winner].hp, maxHp: s.f[s.winner].maxHp, finish: r, lang: 'zh', won: s.winner === 0, rng: seed });
		assert.ok(out.headline && !/[{}]/.test(out.headline + out.line));
	}
	assert.ok(seen.size >= 2, [...seen].join());
});

const base = { weapon: 'Rusty Spoon', foeWeapon: 'Doom Ladle', fighter: 'Ann', foeFighter: 'Bo', time: 12.4, hp: 33, maxHp: 100 };
test('every template fills without leftover braces, both languages', () => {
	for (const [name, pools] of Object.entries(SUMMARY)) {
		for (const side of ['win', 'loss']) {
			assert.ok(pools[side].length >= 4 && pools[side].length <= 6, `${name}.${side} has ${pools[side].length}`);
			for (const [en, zh] of pools[side]) for (const t of [en, zh]) {
				const out = t.replace(/\{(\w+)\}/g, (_, k) => ({ weapon: 'A', foe: 'B', fighter: 'C', foeFighter: 'D', s: '9', hp: '8' }[k] ?? '??'));
				assert.ok(!/[{}]|\?\?/.test(out), `${name}.${side}: ${t}`);
			}
		}
	}
	for (const [name, pools] of Object.entries(SUMMARY_TAIL)) for (const side of ['win', 'loss']) {
		assert.ok(pools[side].length >= 3, name);
		for (const [en, zh] of pools[side]) for (const t of [en, zh]) assert.ok(!/\?\?/.test(t.replace(/\{(weapon|foe|s|hp)\}/g, '')), t);
	}
});
test('fightSummary output never has braces; plain when names/hp missing', () => {
	for (const finish of Object.keys(SUMMARY)) for (const lang of ['en', 'zh']) for (const won of [true, false]) for (let seed = 0; seed < 12; seed++) {
		for (const extra of [{}, { fighter: '', foeFighter: '' }, { hp: undefined, maxHp: undefined }, { time: undefined }]) {
			const r = fightSummary({ ...base, ...extra, lang, won, finish, rng: seed });
			assert.ok(r.headline.length > 0);
			assert.ok(!/[{}]/.test(r.headline + r.line), `${finish} ${lang} ${won}: ${r.headline} | ${r.line}`);
			assert.ok(!/\bundefined\b|NaN/.test(r.headline + r.line));
		}
	}
});
test('deterministic for the same seed, varied across seeds', () => {
	const a = fightSummary({ ...base, lang: 'en', won: true, finish: 'crit', rng: 42 });
	const b = fightSummary({ ...base, lang: 'en', won: true, finish: 'crit', rng: 42 });
	assert.deepEqual(a, b);
	const seen = new Set();
	for (let i = 0; i < 40; i++) seen.add(fightSummary({ ...base, lang: 'en', won: true, finish: 'crit', rng: i }).headline);
	assert.ok(seen.size >= 3);
});
test('rng function accepted; secondary clause appears for kill causes', () => {
	let n = 0;
	const r = fightSummary({ ...base, hp: 98, lang: 'zh', won: true, finish: { main: 'crit', flags: ['crit', 'flawless'] }, rng: () => (n++ % 10) / 10 });
	assert.ok(r.headline && r.line);
	assert.equal(fightSummary({ ...base, lang: 'en', won: true, finish: 'hit', rng: 1 }).line, '');
});
test('weapon name comes first in sentences', () => {
	const r = fightSummary({ ...base, lang: 'en', won: true, finish: 'ultimate', rng: 1 });
	assert.ok(r.headline.includes('Rusty Spoon'));
});

test('every quench scene belongs to a power and its picture is there', () => {
	for (const [power, file] of Object.entries(QUENCH_SCENES)) {
		assert.ok(R.TRAITS[power], power);
		assert.ok(existsSync(new URL(`../playground/onecraft-fx/${file}`, import.meta.url)), file);
	}
});

console.log(process.exitCode ? 'FAILED' : `ok: ${passed} tests passed`);
