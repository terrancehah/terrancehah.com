/* Offline tests for playground/onecraft-oddities.js: the Buster Sword is
   recognised in any orientation, mirrored, at any size and drawn shakily,
   and nothing else is.

   Run:  node tests/onecraft-oddities.test.mjs   (from repo root)
*/

import assert from 'node:assert/strict';
import { ODDITIES, matchOddity } from '../playground/onecraft-oddities.js';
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

console.log(process.exitCode ? `${passed} passed, some failed` : `${passed} passed`);
