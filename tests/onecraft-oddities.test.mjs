/* Offline tests for playground/onecraft-oddities.js: each relic is
   recognised in any orientation, mirrored, at any size and drawn shakily,
   and nothing else is.

   Run:  node tests/onecraft-oddities.test.mjs   (from repo root)
*/

import assert from 'node:assert/strict';
import { ODDITIES, matchOddity, nearOddity } from '../playground/onecraft-oddities.js';
import * as P from '../playground/onecraft-presets.js';
import * as S from '../playground/onecraft-shape.js';
import * as R from '../playground/onecraft-rules.js';
import { readFileSync } from 'node:fs';

const STRINGS_SRC = readFileSync(new URL('../playground/onecraft-i18n.js', import.meta.url), 'utf8');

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
	assert.equal(nearOddity(plain, (k) => k === 'kingdomKey'), null, 'an owned relic is skipped');
});

test('the second relic comes ready, and its hints have words', async () => {
	const o = ODDITIES.kingdomKey;
	const w = R.weaponFromOutline(o.outline, { x: 196, y: 495 }, { ...o.weapon, name: o.name, sheet: P.SHEET, oddity: 'kingdomKey' });
	assert.equal(w.type, 'sword');
	assert.equal(w.trait, 'storm');
	assert.ok(w.stats.mass > 3 && w.stats.mass < 12, `${w.stats.mass.toFixed(1)} kg`);
	const r = R.simulate(w, R.presetWeapon('sword', R.makeRng(2)), 5);
	assert.ok(r.time > 0 && r.winner >= 0);
	assert.equal(o.hints.length, 4);
});

// ---- the newer relics: plainly drawn ones, built from a few numbers
// A rod with a cap at each end: rod and cap widths, cap length, whole length.
const drawnRod = ({ rod = 22, cap = 38, capB = cap, cl = 70, clB = cl, len = 520, hoop = 0, round = false } = {}) => {
	const top = 60, end = top + len, tip = round ? 10 : 0;
	const half = [
		[cap / 2 - tip / 2, top], [cap / 2, top + tip], [cap / 2, top + cl - 8], [cap / 2 + hoop, top + cl - 6], [cap / 2 + hoop, top + cl + 4], [rod / 2, top + cl + 6],
		[rod / 2, end - clB - 6], [capB / 2 + hoop, end - clB - 4], [capB / 2 + hoop, end - clB + 6], [capB / 2, end - clB + 8], [capB / 2, end - tip], [capB / 2 - tip / 2, end],
	];
	return [...half.map(([x, y]) => ({ x: 196 + x, y })), ...half.map(([x, y]) => ({ x: 196 - x, y })).reverse()];
};
// A shaft that opens into two prongs: fork width and depth, prong and shaft
// width, whole length, a twist or a wave down the shaft, a butt cap.
const drawnFork = ({ fork = 76, depth = 185, prong = 17, shaft = 11, len = 550, twist = 7, wave = 0, pom = 0, sharp = false } = {}) => {
	const top = 50, join = top + depth, end = top + len, half = fork / 2;
	// One side of the outline, from the prong's tip down to the butt.
	const side = (s) => {
		const pts = [[half * 0.55, top]];
		for (let i = 1; i <= 8; i++) { const t = i / 8; pts.push([half * (sharp ? 1 : 0.8 + 0.2 * Math.sin(t * Math.PI)), top + t * (depth - 45)]); }
		pts.push([shaft / 2, join]);
		for (let y = join + 12; y < end - 14; y += 8) pts.push([shaft / 2 + twist * Math.max(0, Math.sin(((y - join) / 60) * Math.PI * 2)) + s * wave * Math.sin((y - join) / 45), y]);
		pts.push([pom || shaft / 2, end - 10], [pom || shaft / 2, end]);
		return pts.map(([x, y]) => ({ x: 196 + s * x, y }));
	};
	// The gap between the prongs, from the left tip round the bottom to the right.
	const gap = Array.from({ length: 9 }, (_, i) => { const t = i / 8; return [Math.max(1, (half - prong) * (t < 0.6 ? 1 : 1 - (t - 0.6) * 2.4)), top + 20 + t * (depth - 40)]; });
	return [...side(1), ...side(-1).reverse(), ...gap.map(([x, y]) => ({ x: 196 - x, y })), ...gap.map(([x, y]) => ({ x: 196 + x, y })).reverse()];
};
// A crescent on a handle: head width and depth, how thick the crescent is,
// handle width, whole length, a collar and a pommel.
const drawnMoon = ({ W = 148, H = 122, thick = 46, grip = 15, len = 500, collar = 46, pom = 32, horn = 0.62 } = {}) => {
	const top = 70, R = W / 2, base = top + H, end = top + len, cx = 196;
	// The crescent's two edges: from a horn's tip down to the middle.
	const outer = (s) => Array.from({ length: 12 }, (_, i) => { const t = i / 12; return { x: cx + s * R * (t < 0.45 ? horn + (1 - horn) * Math.sin((t / 0.45) * Math.PI / 2) : Math.cos(((t - 0.45) / 0.55) * Math.PI / 2)), y: top + t * H }; });
	const inner = (s) => Array.from({ length: 10 }, (_, i) => { const t = i / 10, b = (H - thick) * t; return { x: cx + s * R * (t < 0.4 ? horn + (0.72 - horn) * (t / 0.4) : 0.72 * Math.cos(((t - 0.4) / 0.6) * Math.PI / 2)), y: top + 4 + b }; });
	const stem = [[collar / 2, base + 2], [collar / 2, base + 24], [grip / 2, base + 30], [grip / 2, end - 34], [pom / 2, end - 22]];
	return [
		...outer(1), ...stem.map(([x, y]) => ({ x: cx + x, y })), { x: cx, y: end }, ...stem.map(([x, y]) => ({ x: cx - x, y })).reverse(),
		...outer(-1).reverse(), ...inner(-1), { x: cx, y: top + 4 + H - thick }, ...inner(1).reverse(),
	];
};

const NEW = {
	ruyi: {
		build: drawnRod,
		variants: [{}, { rod: 30, cap: 48 }, { rod: 16, cap: 30 }, { cap: 46 }, { cap: 32 }, { cl: 45 }, { cl: 105 }, { len: 420 }, { len: 600 }, { hoop: 6 }, { round: true }, { capB: 44 }, { cl: 60, clB: 90 }, { rod: 40, cap: 64 }],
		kit: ['blunt', 'tempered', 'riposte'],
	},
	longinus: {
		build: drawnFork,
		variants: [{}, { twist: 0 }, { wave: 10, twist: 0 }, { shaft: 22 }, { shaft: 8 }, { len: 460 }, { len: 650 }, { fork: 60 }, { fork: 110 }, { depth: 140 }, { depth: 230 }, { prong: 12 }, { prong: 24, fork: 90 }, { pom: 16 }, { sharp: true }],
		kit: ['spear', 'vampiric', 'reckless'],
	},
	moonStick: {
		build: drawnMoon,
		variants: [{}, { W: 120, H: 100 }, { W: 180, H: 145 }, { grip: 24 }, { grip: 10 }, { len: 420 }, { len: 600 }, { collar: 15 }, { pom: 15 }, { collar: 60, pom: 44 }, { thick: 35 }, { thick: 60 }, { horn: 0.5 }, { horn: 0.75 }],
		kit: ['staff', 'lucky', 'secondWind'],
	},
};

for (const [key, n] of Object.entries(NEW)) {
	const T = ODDITIES[key].outline;
	test(`${key} is recognised however it is drawn`, () => {
		for (const deg of [0, 30, 90, 135, 180, 200, 270]) assert.equal(matchOddity(rot(T, deg)), key, `turned ${deg}°`);
		assert.equal(matchOddity(flip(T)), key, 'mirrored');
		assert.equal(matchOddity(scale(T, 0.4)), key, 'small');
		assert.equal(matchOddity(scale(T, 1.8)), key, 'big');
		assert.equal(matchOddity(shift(S.resample(T, 160, true), 37)), key, 'started elsewhere');
		for (const a of [2, 3, 4]) assert.equal(matchOddity(rot(wobble(T, a), 50)), key, `shaky (${a})`);
	});
	test(`plainly drawn ${key} variants unlock it`, () => {
		assert.ok(n.variants.length >= 12);
		const missed = [];
		for (const v of n.variants) for (const a of [0, 3]) {
			const p = rot(a ? wobble(n.build(v), a) : n.build(v), 25);
			if (matchOddity(p) !== key) missed.push(`${JSON.stringify(v)} shaky ${a}: ${matchOddity(p)}`);
		}
		assert.deepEqual(missed, []);
	});
	test(`${key} comes ready: its fixed kit can fight`, () => {
		const o = ODDITIES[key];
		const w = R.weaponFromOutline(o.outline, { x: 196, y: 495 }, { ...o.weapon, name: o.name, sheet: P.SHEET, oddity: key });
		assert.deepEqual([w.type, w.trait, w.blessing], n.kit);
		assert.equal(w.rarity, 'legendary');
		const r = R.simulate(w, R.presetWeapon('sword', R.makeRng(2)), 5);
		assert.ok(r.time > 0 && r.winner >= 0);
	});
}

test('every hinted relic has four lines, and every signature verb and name has words', () => {
	for (const [k, o] of Object.entries(ODDITIES)) {
		assert.equal(o.hints?.length, 4, k);
		for (const h of o.hints) assert.ok(STRINGS_SRC.includes(`'${h}': ['`), h);
		assert.ok(STRINGS_SRC.includes(`'${o.signature.verb}': '`), o.signature.verb);
		assert.ok(STRINGS_SRC.includes(`${k}: '`), `${k} name`);
	}
});

test('no relic is taken for another', () => {
	for (const [k, o] of Object.entries(ODDITIES)) for (const deg of [0, 90, 180]) for (const a of [0, 3]) {
		const p = rot(a ? wobble(o.outline, a) : o.outline, deg);
		assert.equal(matchOddity(p), k, `${k} at ${deg}° shaky ${a}`);
		assert.equal(nearOddity(p), null, `${k} hints`);
	}
});

test('lookalikes never unlock a relic, and ordinary shapes never hint at any', () => {
	const poly = (a) => a.map(([x, y]) => ({ x, y }));
	const both = (half) => poly([...half.map(([x, y]) => [196 + x, y]), ...half.map(([x, y]) => [196 - x, y]).reverse()]);
	const look = {
		plainStaff: both([[11, 60], [11, 580]]),
		oneHeadedMace: both([[35, 60], [35, 150], [10, 155], [10, 560]]),
		hammer: both([[80, 80], [80, 170], [12, 171], [12, 560]]),
		barbell: both([[55, 70], [60, 100], [55, 140], [10, 145], [10, 495], [55, 500], [60, 540], [55, 570]]),
		bone: drawnRod({ cap: 25 }),
		trident: poly([[140, 60], [156, 60], [158, 200], [188, 200], [188, 50], [204, 50], [204, 200], [234, 200], [236, 60], [252, 60], [250, 225], [202, 228], [202, 570], [190, 570], [190, 228], [142, 225]]),
		notchedWrench: poly([[170, 60], [186, 60], [186, 100], [206, 100], [206, 60], [222, 60], [222, 130], [203, 145], [203, 560], [189, 560], [189, 145], [170, 130]]),
		doubleAxe: both([[8, 85], [80, 60], [95, 120], [80, 180], [8, 160], [8, 560]]),
		anchor: poly([[189, 60], [203, 60], [203, 500], [250, 480], [262, 420], [275, 500], [230, 555], [196, 570], [162, 555], [117, 500], [130, 420], [142, 480], [189, 500]]),
		broadPointed: P.profile(200, [{ y: 540, l: 4 }, { y: 450, l: 4 }, { y: 447, l: 40 }, { y: 423, l: 40 }, { y: 420, l: 35 }, { y: 120, l: 35 }, { y: 60, l: 0 }]),
		cleaver: P.profile(200, [{ y: 540, l: 4 }, { y: 440, l: 4 }, { y: 437, l: 36 }, { y: 100, l: 36 }, { y: 96, l: 0 }]),
	};
	for (const [k, f] of Object.entries(P)) if (/Outline$/.test(k)) look[k] = f();
	const bad = [];
	for (const [k, o] of Object.entries(look)) for (const deg of [0, 45, 90, 180]) for (const a of [0, 3, 4]) {
		const p = rot(a ? wobble(o, a) : o, deg), m = matchOddity(p);
		if (m) bad.push(`${k} ${deg}° shaky ${a} unlocks ${m}`);
		// The made-up lookalikes may be hinted at; the presets and plain blades never.
		if ((/Outline$/.test(k) || ['plainStaff', 'broadPointed', 'cleaver'].includes(k)) && nearOddity(p)) bad.push(`${k} ${deg}° shaky ${a} hints ${nearOddity(p)}`);
	}
	assert.deepEqual(bad, []);
});

test('near misses of the newer relics and the Buster only hint, unless it is owned', () => {
	const slab = (cut) => P.profile(200, [{ y: 546, l: 14 }, { y: 446, l: 14 }, { y: 445.9, l: 40 }, { y: 440, l: 40 }, { y: 439.9, l: 34 }, { y: 110, l: 34 }, { y: 60, l: 34, r: -34 + 68 - cut }]);
	for (const [name, p, key] of [
		['caps a little slight', drawnRod({ cap: 28 }), 'ruyi'],
		['prongs too shallow', drawnFork({ depth: 80, fork: 60 }), 'longinus'],
		['a shallow crescent', drawnMoon({ H: 60, thick: 30 }), 'moonStick'],
		['a tip barely clipped', slab(28), 'buster'],
	]) {
		assert.equal(matchOddity(p), null, name);
		assert.equal(nearOddity(p), key, name);
		assert.equal(nearOddity(p, (k) => k === key), null, `${name}, owned`);
	}
});

test('quick shots cannot hold a relic off for a whole fight', () => {
	const gun = { ...R.weaponFromOutline(P.swordOutline(), P.PRESET_GRIP, { type: 'gun', colours: { head: 'bone', haft: 'darksteel', grip: 'bone' }, trait: 'swift', strength: 1.75, blessing: 'hawkEye' }), wielder: 'mystic' };
	for (const [key, o] of Object.entries(ODDITIES)) {
		const relic = { oddity: key, ...R.weaponFromOutline(o.outline, { x: 196, y: 495 }, { ...o.weapon, sheet: P.SHEET, oddity: key }), wielder: 'knight' };
		let wins = 0;
		for (let i = 0; i < 40; i++) wins += R.simulate(gun, relic, i + 1).winner === 0;
		assert.ok(wins <= 24, `${key}: the gun won ${wins} of 40`);
	}
});

console.log(process.exitCode ? `${passed} passed, some failed` : `${passed} passed`);
