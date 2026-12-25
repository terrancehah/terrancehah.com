/* Offline tests for playground/onecraft-oddities.js: the Buster Sword is
   recognised in any orientation, mirrored, at any size and drawn shakily,
   and nothing else is.

   Run:  node tests/onecraft-oddities.test.mjs   (from repo root)
*/

import assert from 'node:assert/strict';
import { ODDITIES, matchOddity, nearOddity } from '../playground/onecraft-oddities.js';
import * as P from '../playground/onecraft-presets.js';
import * as S from '../playground/onecraft-shape.js';
import * as R from '../playground/onecraft-rules.js';

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.message}`); process.exitCode = 1; }
}

const T = ODDITIES.buster.outline;
const rot = (p, deg) => { const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180); return p.map((q) => ({ x: q.x * c - q.y * s, y: q.x * s + q.y * c })); };
const wobble = (p, a) => S.resample(p, 140, true).map((q, i) => ({ x: q.x + a * Math.sin(i * 1.7) * Math.cos(i * 0.3), y: q.y + a * Math.cos(i * 1.3) }));
const scale = (p, k) => p.map((q) => ({ x: q.x * k, y: q.y * k }));
const flip = (p) => p.map((q) => ({ x: -q.x, y: q.y }));
// Starting the stroke somewhere else on the outline.
const shift = (p, n) => [...p.slice(n), ...p.slice(0, n)];

test('the Buster Sword is recognised however it is drawn', () => {
	for (const deg of [0, 30, 90, 135, 180, 200, 270]) assert.equal(matchOddity(rot(T, deg)), 'buster', `turned ${deg}°`);
	assert.equal(matchOddity(flip(T)), 'buster', 'mirrored');
	assert.equal(matchOddity(scale(T, 0.4)), 'buster', 'small');
	assert.equal(matchOddity(scale(T, 1.8)), 'buster', 'big');
	assert.equal(matchOddity(shift(S.resample(T, 120, true), 37)), 'buster', 'started elsewhere');
	for (const a of [3, 6, 8]) assert.equal(matchOddity(rot(wobble(T, a), 50)), 'buster', `shaky (${a})`);
});

test('ordinary weapons, and close look-alikes, never unlock it', () => {
	const broadPointed = P.profile(200, [{ y: 540, l: 4 }, { y: 450, l: 4 }, { y: 447, l: 40 }, { y: 423, l: 40 }, { y: 420, l: 35 }, { y: 120, l: 35 }, { y: 60, l: 0 }]);
	const cleaver = P.profile(200, [{ y: 540, l: 4 }, { y: 440, l: 4 }, { y: 437, l: 36 }, { y: 100, l: 36 }, { y: 96, l: 0 }]);
	const shapes = { sword: P.swordOutline(), axe: P.axeOutline(), mace: P.maceOutline(), spear: P.spearOutline(), scythe: P.scytheOutline(), staff: P.staffOutline(), broadPointed, cleaver };
	for (const [k, o] of Object.entries(shapes)) for (const deg of [0, 90, 180]) assert.equal(matchOddity(rot(o, deg)), null, `${k} at ${deg}°`);
});

test('the Buster Sword comes ready: a sword with its fixed kit that can fight', () => {
	const o = ODDITIES.buster;
	const w = R.weaponFromOutline(o.outline, { x: 196, y: 495 }, { ...o.weapon, name: o.name, sheet: P.SHEET });
	assert.equal(w.type, 'sword');
	assert.equal(w.trait, 'heavy');
	assert.equal(w.blessing, 'ironWill');
	assert.ok(w.stats.mass > 3, `a big blade is heavy (${w.stats.mass.toFixed(1)} kg)`);
	const r = R.simulate(w, R.presetWeapon('sword', R.makeRng(2)), 5);
	assert.ok(r.time > 0 && r.winner >= 0);
});

test('rough, hand-drawn-style Busters still unlock it', () => {
	const buster = ({ w = 34, clip = 50, guard = 6, grip = 14, gripLen = 90, len = 380 }) => {
		const top = 60, bladeEnd = top + len, gEnd = bladeEnd + guard, gripEnd = gEnd + gripLen;
		return P.profile(200, [
			{ y: gripEnd, l: grip }, { y: gEnd, l: grip }, { y: gEnd - 0.1, l: w + 6 }, { y: bladeEnd, l: w + 6 }, { y: bladeEnd - 0.1, l: w },
			{ y: top + clip, l: w }, { y: top, l: w, r: -w + 8 },
		]);
	};
	for (const v of [{}, { w: 44 }, { w: 26 }, { clip: 25 }, { clip: 90 }, { grip: 22 }, { gripLen: 150 }, { len: 280 }, { guard: 14 }])
		assert.equal(matchOddity(rot(buster(v), 25)), 'buster', JSON.stringify(v));
});

test('Terrance’s own Buster drawings unlock it (big guard, long grip)', () => {
	const one = [[240,213],[241,245],[239,330],[241,420],[241,500],[242,568],[262,570],[263,600],[222,605],[220,640],[222,700],[220,728],[200,729],[198,700],[198,640],[203,606],[153,603],[152,573],[168,570],[167,500],[160,420],[162,330],[163,262],[200,240]];
	const two = [[250,152],[252,250],[255,350],[258,450],[260,520],[262,550],[275,552],[276,598],[228,602],[226,650],[225,720],[203,722],[200,650],[195,602],[155,590],[160,555],[178,552],[180,450],[178,350],[176,250],[175,190],[212,170]];
	for (const [k, raw] of [['first', one], ['second', two]]) {
		const pts = S.resample(raw.map(([x, y]) => ({ x, y })), 180, true);
		assert.equal(matchOddity(pts), 'buster', k);
		// Drawn the other way round (mirrored left to right), at any angle.
		const flipped = S.resample(raw.map(([x, y]) => ({ x: 400 - x, y })), 180, true);
		for (const d of [0, 15, -15, 30, 90, 180]) {
			const c = Math.cos((d * Math.PI) / 180), sn = Math.sin((d * Math.PI) / 180);
			const p = flipped.map(({ x, y }) => ({ x: 200 + (x - 200) * c - (y - 400) * sn, y: 400 + (x - 200) * sn + (y - 400) * c }));
			assert.equal(matchOddity(p), 'buster', `${k} mirrored ${d}°`);
		}
	}
});

// ---- the second relic
const K = ODDITIES.kingdomKey.outline;
// A plainly drawn one: every part can be bigger, smaller, rounder.
const drawnKey = ({ sh = 9, guard = 65, gl = 130, teeth = 3, out = 60, tl = 75, len = 380, notch = 0, round = false, pom = 10 } = {}) => {
	const cx = 196, top = 60, y0 = top + 15, step = tl / (teeth * 2 - 1), g0 = top + len, right = [[cx + sh, top]];
	for (let i = 0; i < teeth; i++) {
		right.push([cx + sh + out, y0 + i * 2 * step], [cx + sh + out, y0 + (i * 2 + 1) * step]);
		if (i < teeth - 1) right.push([cx + sh + out * notch, y0 + (i * 2 + 1) * step + 1], [cx + sh + out * notch, y0 + (i * 2 + 2) * step - 1]);
	}
	const bow = round
		? Array.from({ length: 12 }, (_, i) => { const a = -Math.PI / 2 + (Math.PI * (i + 0.5)) / 12; return [cx + guard * Math.cos(a), g0 + gl / 2 + (gl / 2) * Math.sin(a)]; })
		: [[cx + guard * 0.8, g0], [cx + guard, g0 + gl * 0.8], [cx + guard * 0.8, g0 + gl]];
	right.push([cx + sh, y0 + tl + 2], [cx + sh, g0], ...bow, [cx + pom, g0 + gl + 20]);
	return [...right, [cx - pom, g0 + gl + 20], ...bow.map(([x, y]) => [2 * cx - x, y]).reverse(), [cx - sh, g0], [cx - sh, top]].map(([x, y]) => ({ x, y }));
};

test('the second relic is recognised however it is drawn', () => {
	for (const deg of [0, 30, 90, 135, 180, 200, 270]) assert.equal(matchOddity(rot(K, deg)), 'kingdomKey', `turned ${deg}°`);
	assert.equal(matchOddity(flip(K)), 'kingdomKey', 'mirrored');
	assert.equal(matchOddity(scale(K, 0.4)), 'kingdomKey', 'small');
	assert.equal(matchOddity(shift(S.resample(K, 160, true), 37)), 'kingdomKey', 'started elsewhere');
	for (const v of [{}, { teeth: 2 }, { teeth: 4 }, { notch: 0.4 }, { notch: 0.6 }, { out: 35 }, { out: 90 }, { sh: 16 }, { sh: 5 }, { guard: 45 }, { guard: 95 }, { gl: 80 }, { gl: 190 }, { len: 260 }, { len: 480 }, { round: true }, { tl: 45 }, { tl: 120 }, { pom: 30 }])
		for (const a of [0, 3, 5]) assert.equal(matchOddity(rot(a ? wobble(drawnKey(v), a) : drawnKey(v), 25)), 'kingdomKey', `${JSON.stringify(v)} shaky ${a}`);
});

test('ordinary weapons never unlock or hint at the second relic; a near miss only hints', () => {
	for (const [k, f] of Object.entries(P)) if (/Outline$/.test(k)) for (const deg of [0, 45, 90, 180]) for (const a of [0, 4]) {
		const p = rot(a ? wobble(f(), a) : f(), deg);
		assert.notEqual(matchOddity(p), 'kingdomKey', `${k} at ${deg}°`);
		assert.equal(nearOddity(p), null, `${k} at ${deg}° hints`);
	}
	assert.equal(nearOddity(ODDITIES.buster.outline), null);
	const plain = drawnKey({ teeth: 1, tl: 70 });
	assert.equal(matchOddity(plain), null);
	assert.equal(nearOddity(plain), 'kingdomKey');
	assert.equal(nearOddity(K), null, 'a match is not a near miss');
});

test('the second relic comes ready, and its hints have words', async () => {
	const o = ODDITIES.kingdomKey;
	const w = R.weaponFromOutline(o.outline, { x: 196, y: 495 }, { ...o.weapon, name: o.name, sheet: P.SHEET, oddity: 'kingdomKey' });
	assert.equal(w.type, 'sword');
	assert.equal(w.trait, 'storm');
	assert.ok(w.stats.mass > 3 && w.stats.mass < 12, `${w.stats.mass.toFixed(1)} kg`);
	const r = R.simulate(w, R.presetWeapon('sword', R.makeRng(2)), 5);
	assert.ok(r.time > 0 && r.winner >= 0);
	assert.equal(o.hints.length, 3);
});

console.log(process.exitCode ? `${passed} passed, some failed` : `${passed} passed`);
