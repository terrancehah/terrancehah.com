/* Offline unit tests for playground/onecraft-shape.js and the
   preset outlines. Pure Node — no DOM, no three.js.

   Run:  node tests/onecraft-shape.test.mjs   (from repo root)
*/

import assert from 'node:assert/strict';
import * as S from '../playground/onecraft-shape.js';
import * as P from '../playground/onecraft-presets.js';

const RING = { ...P.PRESET_GRIP, r: 34 };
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

// Transform helpers for robustness variants (about the grip point).
const about = (pts, f) => pts.map((p) => f(p.x - RING.x, p.y - RING.y));
const rotate = (pts, deg) => {
	const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
	return about(pts, (x, y) => ({ x: RING.x + x * c - y * s, y: RING.y + x * s + y * c }));
};
const scale = (pts, k) => about(pts, (x, y) => ({ x: RING.x + x * k, y: RING.y + y * k }));
const flipX = (pts) => about(pts, (x, y) => ({ x: RING.x - x, y: RING.y + y }));
// Deterministic hand wobble.
const wobble = (pts, amp) => S.resample(pts, 160).map((p, i) => ({
	x: p.x + amp * Math.sin(i * 1.7) * Math.cos(i * 0.31),
	y: p.y + amp * Math.cos(i * 1.3),
}));

const typeOf = (outline, ring = RING) => {
	const r = S.readWeapon(outline, ring);
	assert.ok(!r.error, `unexpected error ${r.error}`);
	return r.type;
};

const CASES = {
	sword: P.swordOutline,
	axe: P.axeOutline,
	blunt: P.maceOutline,
	spear: P.spearOutline,
	staff: P.staffOutline,
	scythe: P.scytheOutline,
};

// Scribbles are no longer a type of their own: they read as a real weapon.
test('a scribble reads as the closest real weapon, never an oddity', () => {
	const t = typeOf(P.squiggleOutline());
	assert.notEqual(t, 'oddity');
	assert.ok(S.TYPES[t]);
});

for (const [want, make] of Object.entries(CASES)) {
	test(`${want} classifies as ${want}`, () => assert.equal(typeOf(make()), want));
	test(`${want} survives a 15° tilt`, () => assert.equal(typeOf(rotate(make(), 15)), want));
	test(`${want} survives being drawn small`, () => assert.equal(typeOf(scale(make(), 0.7)), want));
	test(`${want} survives a shaky hand`, () => assert.equal(typeOf(wobble(make(), 1.5)), want));
}

test('sickle (all bend, no head) reads as a scythe', () => assert.equal(typeOf(P.sickleOutline()), 'scythe'));
test('axe with its head on the left is still an axe', () => assert.equal(typeOf(flipX(P.axeOutline())), 'axe'));
test('axe drawn upside-down on the sheet is still an axe', () => assert.equal(typeOf(rotate(P.axeOutline(), 180)), 'axe'));

test('classify returns every type ranked best first', () => {
	const r = S.classify(S.analyse(P.swordOutline(), P.PRESET_GRIP));
	assert.equal(r.length, Object.keys(S.TYPES).length);
	for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].score >= r[i].score);
});

test('sword has a guard; spear and mace do not', () => {
	const g = (o) => S.analyse(o, S.findGrip(o, RING)).guard;
	assert.equal(g(P.swordOutline()), true);
	assert.equal(g(P.spearOutline()), false);
	assert.equal(g(P.maceOutline()), false);
});

test('scythe head is a thin crescent, axe head is solid', () => {
	const fill = (o) => S.analyse(o, S.findGrip(o, RING)).headFill;
	assert.ok(fill(P.scytheOutline()) < 0.6);
	assert.ok(fill(P.axeOutline()) > 0.75);
});

test('missing the hand ring is reported, not thrown', () => {
	assert.equal(S.readWeapon(P.swordOutline(), { x: 20, y: 20, r: 30 }).error, 'grip');
});

test('tiny scribbles are rejected as too small', () => {
	assert.equal(S.readWeapon(scale(P.swordOutline(), 0.1), RING).error, 'small');
});

test('a knotted stroke is flagged as tangled', () => {
	const knot = Array.from({ length: 200 }, (_, i) => {
		const t = (i / 200) * Math.PI * 2;
		return { x: 195 + 120 * Math.sin(5 * t), y: 330 + 190 * Math.sin(4 * t + 0.4) };
	});
	assert.equal(S.readWeapon(knot, { x: 195, y: 330, r: 40 }).error, 'tangled');
});

test('resample keeps count and spacing', () => {
	const sq = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
	const r = S.resample(sq, 40);
	assert.equal(r.length, 40);
	for (let i = 1; i < r.length; i++) assert.ok(Math.abs(S.dist(r[i - 1], r[i]) - 10) < 1e-6);
});

test('resample of a degenerate stroke does not produce NaN', () => {
	const r = S.resample([{ x: 5, y: 5 }, { x: 5, y: 5 }], 10);
	assert.ok(r.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test('signed area, centroid, bounds and point-in-polygon on a square', () => {
	const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
	assert.equal(Math.abs(S.signedArea(sq)), 100);
	assert.deepEqual(S.centroid(sq), { x: 5, y: 5 });
	assert.equal(S.bounds(sq).w, 10);
	assert.equal(S.pointInPolygon({ x: 5, y: 5 }, sq), true);
	assert.equal(S.pointInPolygon({ x: 15, y: 5 }, sq), false);
	assert.equal(S.distanceToPolygon({ x: 15, y: 5 }, sq), 5);
});

test('self-crossings: square has none, bow-tie has one', () => {
	assert.equal(S.countSelfCrossings([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]), 0);
	assert.equal(S.countSelfCrossings([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }]), 1);
});

test('closeStroke seals small gaps and refuses wide ones', () => {
	const arc = Array.from({ length: 30 }, (_, i) => ({ x: 100 * Math.cos(i / 5), y: 100 * Math.sin(i / 5) }));
	assert.equal(S.closeStroke(arc, 200).length, 30);
	assert.equal(S.closeStroke(arc.slice(0, 15), 20), null);
	assert.equal(S.closeStroke(arc.slice(0, 5), 999), null);
});

test('mirror: ends snap to the fold and the result is symmetric', () => {
	const half = [{ x: 200, y: 560 }, { x: 210, y: 540 }, { x: 212, y: 470 }, { x: 240, y: 465 }, { x: 212, y: 450 }, { x: 210, y: 140 }, { x: 196, y: 90 }];
	const m = S.mirrorOutline(half, 195);
	assert.equal(m[0].x, 195);
	assert.equal(m[half.length - 1].x, 195);
	assert.equal(m.length, half.length * 2 - 2);
	assert.ok(Math.abs(S.centroid(m).x - 195) < 1e-6);
});

test('mirror: points that stray over the fold are clamped', () => {
	const m = S.mirrorOutline([{ x: 195, y: 500 }, { x: 230, y: 400 }, { x: 180, y: 300 }, { x: 230, y: 200 }, { x: 195, y: 100 }], 195);
	assert.ok(m.slice(0, 5).every((p) => p.x >= 195));
});

test('mirrored sword half classifies as a sword', () => {
	const half = P.swordOutline().filter((p) => p.x >= 195);
	assert.equal(typeOf(S.mirrorOutline(half, 195)), 'sword');
});

test('physical stats: mace is heavier and slower than spear', () => {
	const st = (o, t) => S.physicalStats(S.analyse(o, S.findGrip(o, RING)), t);
	const mace = st(P.maceOutline(), 'blunt'), spear = st(P.spearOutline(), 'spear');
	assert.ok(mace.mass > spear.mass);
	assert.ok(mace.speed < spear.speed);
	assert.ok(mace.balance > spear.balance * 0.9);
});

test('physical stats: bigger drawings reach further; gold weighs more than bone', () => {
	const a1 = S.analyse(P.swordOutline(), P.PRESET_GRIP);
	const a2 = S.analyse(scale(P.swordOutline(), 0.6), P.PRESET_GRIP);
	assert.ok(S.physicalStats(a1, 'sword').reach > S.physicalStats(a2, 'sword').reach);
	assert.ok(S.physicalStats(a1, 'sword', 'gold').mass > S.physicalStats(a1, 'sword', 'bone').mass);
});

test('reach is grip to tip even when the hand is at the very end', () => {
	const o = P.staffOutline();
	const grip = { x: 195, y: 590 };
	const a = S.analyse(o, grip);
	assert.ok(Math.abs(S.physicalStats(a, 'staff').reach - S.dist(grip, a.tip) / S.PX_PER_M) < 1e-9);
});

test('rate clamps to 1..5', () => {
	assert.equal(S.rate(-10, 0, 10), 1);
	assert.equal(S.rate(5, 0, 10), 3);
	assert.equal(S.rate(99, 0, 10), 5);
});

test('hand-drawn sword with the hand ring on its guard reads as a sword', () => {
	// Traced from a real phone drawing: wide grip, lopsided guard wings.
	const o = [[170, 190], [245, 145], [238, 300], [236, 450], [232, 600], [330, 548], [332, 556], [240, 640], [244, 720], [240, 790],
		[192, 792], [186, 720], [182, 672], [110, 706], [104, 688], [178, 640], [168, 500], [166, 350]].map(([x, y]) => ({ x, y }));
	assert.equal(typeOf(o, { x: 210, y: 655, r: 34 }), 'sword');
});

test('sheet scale: a full-height drawing is about 1.7 m on any screen', () => {
	assert.ok(Math.abs(S.pxPerMFor({ h: 620 }) - 360) < 5);
	assert.ok(Math.abs(780 / S.pxPerMFor({ h: 780 }) - 1.72) < 1e-9);
});

test('part profile splits the weapon into grip, haft and head', () => {
	const a = S.analyse(P.axeOutline(), P.PRESET_GRIP);
	const { bins, bands } = S.partProfile(a);
	assert.ok(bands.gripEnd < bands.headStart);
	for (const part of ['grip', 'haft', 'head']) assert.ok(bins.some((b) => b.part === part && b.area > 0), part);
});

// Two-sided heads: a hammer, a lopsided hammer and a double-bit axe all
// stick out on both sides of the handle, so they read as maces.
const hammer = (l, r) => P.profile(195, [
	{ y: 578, l: 9 }, { y: 250, l: 9 }, { y: 248, l, r }, { y: 160, l, r }, { y: 158, l: 9 }, { y: 150, l: 0 },
]);
const doubleBit = () => P.profile(195, [
	{ y: 578, l: 9 }, { y: 240, l: 9 }, { y: 225, l: 30 }, { y: 195, l: 70 }, { y: 160, l: 82 }, { y: 125, l: 66 }, { y: 112, l: 9 }, { y: 100, l: 0 },
]);
test('a hammer head (both sides) reads as a mace', () => assert.equal(typeOf(hammer(70, 70)), 'blunt'));
test('a lopsided hammer still reads as a mace', () => assert.equal(typeOf(hammer(40, 75)), 'blunt'));
test('a hand-shaky, tilted hammer reads as a mace', () => assert.equal(typeOf(wobble(rotate(hammer(55, 70), -12), 2)), 'blunt'));
test('a double-bit axe reads as a mace', () => assert.equal(typeOf(doubleBit()), 'blunt'));
test('two-sidedness: mace and hammer high, axe low', () => {
	const t = (o) => S.analyse(o, P.PRESET_GRIP).twoSided;
	assert.ok(t(P.maceOutline()) > 0.8 && t(hammer(70, 70)) > 0.8);
	assert.ok(t(P.axeOutline()) < 0.2);
});

test('custom part seams are kept, but the grip always holds the hand', () => {
	const a = S.analyse(P.swordOutline(), P.PRESET_GRIP);
	const own = S.partBands(a, S.PX_PER_M, { gripEnd: 0.3, headStart: 0.5 });
	assert.deepEqual(own, { gripEnd: 0.3, headStart: 0.5, gripTilt: 0, headTilt: 0 });
	const bad = S.partBands(a, S.PX_PER_M, { gripEnd: 0, headStart: 0.01 });
	assert.ok(bad.gripEnd > -a.vMin / a.L && bad.headStart > bad.gripEnd);
});


// Hanging blades: a war scythe with a spike on the other side is two-sided,
// but its blade hangs back down beside the haft, so it is a scythe. A
// shepherd's crook hangs too, but no wider than its handle: a staff.
const warScythe = () => [[205, 772], [225, 772], [222, 700], [212, 600], [207, 450], [205, 292], [230, 288], [270, 296], [305, 320], [330, 360],
	[350, 412], [356, 380], [348, 335], [325, 295], [295, 265], [262, 250], [242, 252], [240, 224], [222, 246], [165, 252], [135, 246],
	[100, 272], [70, 288], [72, 312], [130, 302], [182, 292], [185, 400], [190, 550], [195, 700]].map(([x, y]) => ({ x: (x - 20) * 0.82, y: (y - 70) * 0.82 }));
const WAR_RING = { x: 156, y: 480, r: 30 };
const crook = () => {
	const line = [];
	for (let i = 0; i < 20; i++) line.push({ x: 195, y: 585 - i * (440 / 19) });
	for (let i = 1; i <= 16; i++) { const t = Math.PI - i * (Math.PI * 1.15 / 16); line.push({ x: 225 + 30 * Math.cos(t), y: 145 - 30 * Math.sin(t) }); }
	return P.ribbon(line, 8);
};
const bearded = () => P.profile(195, [{ y: 578, l: 9 }, { y: 260, l: 9 }, { y: 255, l: 9, r: 20 }, { y: 230, l: 9, r: 70 }, { y: 170, l: 10, r: 85 },
	{ y: 120, l: 10, r: 88 }, { y: 104, l: 10, r: 60 }, { y: 98, l: 8, r: 8 }, { y: 86, l: 7 }]);
test('a war scythe with a back spike reads as a scythe, not a mace', () => assert.equal(typeOf(warScythe(), WAR_RING), 'scythe'));
test('a shaky war scythe still reads as a scythe', () => assert.equal(typeOf(wobble(warScythe(), 1.5), WAR_RING), 'scythe'));
test('a shepherd’s crook reads as a staff', () => assert.equal(typeOf(crook()), 'staff'));
test('a bearded axe is still an axe', () => assert.equal(typeOf(bearded()), 'axe'));
test('hook: the war scythe hangs, the mace and axe do not', () => {
	assert.ok(S.analyse(warScythe(), WAR_RING).hook > 0.15);
	assert.equal(S.analyse(P.maceOutline(), P.PRESET_GRIP).hook, 0);
	assert.equal(S.analyse(P.axeOutline(), P.PRESET_GRIP).hook, 0);
});
// A wide two-winged head (a mirrored double axe, traced from a phone): the
// far end is between the wing tips, so it isn't read as tilted or bent.
const doubleAxe = () => {
	const half = [[215, 770], [195, 770], [193, 700], [190, 640], [192, 560], [200, 520], [203, 420], [200, 355], [100, 365], [88, 360], [75, 280], [90, 180], [140, 215], [180, 195], [195, 210], [200, 193], [215, 190]];
	const raw = [...half, ...half.slice(0, -1).reverse().map(([x, y]) => [430 - x, y])];
	return S.resample(raw.map(([x, y]) => ({ x: (x - 20) * 0.82, y: (y - 70) * 0.82 })), 220, true);
};
const AXE_RING = { x: 160, y: 508, r: 30 };
test('a drawn double axe reads as a mace', () => assert.equal(typeOf(doubleAxe(), AXE_RING), 'blunt'));
test('mirrored drawings are never scythes', () => {
	const r = S.readWeapon(warScythe(), WAR_RING, { mirror: true });
	assert.notEqual(r.type, 'scythe');
	assert.equal(S.readWeapon(doubleAxe(), AXE_RING, { mirror: true }).type, 'blunt');
});

// Seams drawn at an angle: they cut across slices, and parts follow them.
test('tilted seams split the weapon along the drawn line', () => {
	const a = S.analyse(P.axeOutline(), P.PRESET_GRIP);
	const flat = S.partBands(a, S.PX_PER_M);
	const tilted = S.partBands(a, S.PX_PER_M, { ...flat, headTilt: 0.6 });
	assert.ok(Math.abs(tilted.headTilt - 0.6) < 1e-9);
	assert.equal(S.partBands(a, S.PX_PER_M, { ...flat, headTilt: 3 }).headTilt, S.MAX_TILT);
	// Across the seam, the two sides of the weapon land in different parts.
	const h = S.seamLine(a, tilted, 'head');
	const left = S.partOf(a, tilted, h.u0 - 30, h.v0 + 5), right = S.partOf(a, tilted, h.u0 + 30, h.v0 + 5);
	assert.notEqual(left, right);
	// Area is conserved however the seams lean.
	const sum = (b) => S.partProfile(a, S.PX_PER_M, b).bins.reduce((t, x) => t + x.area, 0);
	assert.ok(Math.abs(sum(tilted) - sum(flat)) / sum(flat) < 0.05);
});

// Seams drawn freehand: a short line across the scythe's stick, just under
// the head, cuts only the stick. The blade hanging beside it stays head,
// where a straight seam carried edge to edge would have cut the blade too.
test('a short drawn seam cuts only what it crosses', () => {
	const a = S.analyse(warScythe(), WAR_RING);
	const flat = S.partBands(a, S.PX_PER_M);
	// Find the stick's middle a little below the head's crossbar.
	const v = a.vMin + 0.72 * a.L;
	const runs = [];
	for (let u = -200; u < 200; u += 1) if (S.pointInPolygon({ x: u, y: v }, a.local.map((q) => ({ x: q.u, y: q.v })))) runs.push(u);
	const stick = runs.filter((u) => Math.abs(u - a.center[Math.floor(0.3 * a.BINS)]) < 30);
	const c = stick.reduce((t, u) => t + u, 0) / stick.length;
	const drawn = S.partBands(a, S.PX_PER_M, { ...flat, headStart: 0.72, headPath: [[c - 14, v], [c + 14, v]] });
	const straight = S.partBands(a, S.PX_PER_M, { ...flat, headStart: 0.72, headTilt: 0 });
	// The blade's tip (far from the stick, low down) is head with the drawn
	// seam; the straight one wrongly puts it below the seam.
	const blade = a.local.reduce((m, q) => (Math.abs(q.u - c) > 60 && q.v < v - 4 && q.v > v - 80 && (!m || q.v < m.v) ? q : m), null);
	assert.ok(blade, 'found the hanging blade');
	const bu = blade.u + Math.sign(c - blade.u) * 3, bv = blade.v + 3;
	assert.equal(S.partOf(a, drawn, bu, bv), 'head');
	assert.notEqual(S.partOf(a, straight, bu, bv), 'head');
	// The stick just below the drawn seam is haft, above it head.
	assert.equal(S.partOf(a, drawn, c, v - 6), 'haft');
	assert.equal(S.partOf(a, drawn, c, v + 10), 'head');
	// Mass is conserved.
	const sum = (b) => S.partProfile(a, S.PX_PER_M, b).bins.reduce((t, x) => t + x.area, 0);
	assert.ok(Math.abs(sum(drawn) - sum(flat)) / sum(flat) < 0.06);
});


// Spear, staff or mace: a spear's head is a small blade that narrows to a
// point; a staff's knob or orb is small for its length with no point; a
// mace's lump is big and stays full to the top.
const orb = (cy, rad, shaft) => {
	const rows = [];
	for (let i = 0; i <= 14; i++) {
		const y = cy + rad - (i / 14) * 2 * rad;
		rows.push({ y, l: Math.max(shaft, Math.sqrt(Math.max(0, rad * rad - (y - cy) ** 2))) });
	}
	return [...rows, { y: cy - rad - 2, l: 0 }];
};
const leafSpear = () => P.profile(195, [{ y: 580, l: 8 }, { y: 205, l: 8 }, { y: 190, l: 26 }, { y: 150, l: 32 }, { y: 110, l: 18 }, { y: 60, l: 0 }]);
const broadSpear = () => P.profile(195, [{ y: 580, l: 10 }, { y: 170, l: 10 }, { y: 160, l: 45 }, { y: 120, l: 30 }, { y: 70, l: 0 }]);
const orbStaff = () => P.profile(195, [{ y: 590, l: 9 }, { y: 158, l: 9 }, ...orb(128, 28, 9)]);
const ballMace = () => P.profile(195, [{ y: 590, l: 11 }, { y: 175, l: 11 }, ...orb(135, 40, 11)]);
test('a leaf-bladed spear reads as a spear, not a mace', () => assert.equal(typeOf(leafSpear()), 'spear'));
test('a broad-bladed spear reads as a spear', () => assert.equal(typeOf(broadSpear()), 'spear'));
test('a staff with a small orb reads as a staff', () => assert.equal(typeOf(orbStaff()), 'staff'));
test('a big ball on a stick still reads as a mace', () => assert.equal(typeOf(ballMace()), 'blunt'));
test('taper: spear heads narrow to the tip, mace heads stay full', () => {
	const t = (o) => S.analyse(o, P.PRESET_GRIP).taper;
	assert.ok(t(leafSpear()) < 0.45 && t(P.spearOutline()) < 0.45);
	assert.ok(t(P.maceOutline()) > 0.6 && t(ballMace()) > 0.6);
});

// A thick shepherd's crook drawn on a phone: the curl is wider than the
// pole but hollow and hangs back down, so it's a wand (the "staff" type),
// not a mace.
const fatCrook = () => [[500, 1415], [445, 1400], [410, 1150], [370, 880], [330, 780], [285, 775], [270, 650], [200, 610], [155, 520], [165, 430], [230, 370], [320, 360], [410, 385], [465, 440], [470, 500], [440, 525], [405, 430], [360, 420], [300, 440], [265, 500], [275, 560], [330, 575], [350, 560], [345, 520], [315, 505], [300, 515], [300, 470], [330, 465], [370, 500], [360, 580], [300, 605], [350, 640], [355, 700], [400, 860], [440, 1100], [475, 1300]].map(([x, y]) => ({ x: x * 0.42, y: y * 0.42 }));
test('a fat shepherd’s crook reads as a wand, not a mace', () => assert.equal(typeOf(fatCrook(), { x: 470 * 0.42, y: 1310 * 0.42, r: 34 }), 'staff'));

// Mace needs mass: a thin curl, spiral or ring of ribbon on a rod is a wand
// however wide it is; a solid ball, block or spiked head is a mace.
const MASS = {
	'spiral-curl wand': ['staff', P.spiralWandOutline],
	'ring-topped wand': ['staff', P.ringWandOutline],
	'knob staff': ['staff', P.knobStaffOutline],
	'heavy mace': ['blunt', P.maceOutline],
	'hammer block': ['blunt', P.hammerOutline],
	'spiked-ball mace': ['blunt', P.spikedMaceOutline],
};
for (const [name, [want, make]] of Object.entries(MASS)) {
	test(`${name} reads as ${want}`, () => assert.equal(typeOf(make()), want));
	test(`${name} survives a 15° tilt`, () => assert.equal(typeOf(rotate(make(), 15)), want));
	test(`${name} survives being drawn small`, () => assert.equal(typeOf(scale(make(), 0.7)), want));
	test(`${name} survives a shaky hand`, () => assert.equal(typeOf(wobble(make(), 1.5)), want));
}
test('headSolidity: curls and rings are thin ribbon, balls and blocks are solid', () => {
	const hs = (o) => S.analyse(o, S.findGrip(o, RING)).headSolidity;
	assert.ok(hs(P.spiralWandOutline()) < 0.45 && hs(P.ringWandOutline()) < 0.45);
	assert.ok(hs(P.maceOutline()) > 0.62 && hs(P.hammerOutline()) > 0.62 && hs(P.spikedMaceOutline()) > 0.62);
});

// ---- Lassos: parts are circled, not cut with lines.

const BOW_GRIP = S.findGrip(P.bowOutline(), RING);
const bowParts = (lassos = null) => S.partsFromLassos(P.bowOutline(), BOW_GRIP, lassos, { type: 'bow' });
const loopAround = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

test('a bow\'s string is found: thin, straight, beside the limb', () => {
	const a = S.analyse(P.bowOutline(), BOW_GRIP);
	const s = S.findBowString(a);
	assert.ok(s, 'string found');
	assert.ok(s.vB - s.vA > a.L * 0.6);
	// Nothing like a string on a sword.
	assert.equal(S.findBowString(S.analyse(P.swordOutline(), S.findGrip(P.swordOutline(), RING))), null);
});

test('bow lasso: string points are head-role (string), body points haft, the ring grip', () => {
	const own = bowParts({ head: [loopAround(246, 120, 280, 540)], grip: [loopAround(BOW_GRIP.x - 40, BOW_GRIP.y - 40, BOW_GRIP.x + 40, BOW_GRIP.y + 40)] });
	assert.equal(own.at(262, 300), 'head');
	assert.equal(own.nameAt(262, 300), 'string');
	assert.equal(own.at(120, 330), 'haft');
	assert.equal(own.nameAt(120, 330), 'body');
	assert.equal(own.at(BOW_GRIP.x, BOW_GRIP.y), 'grip');
	assert.equal(own.nameAt(BOW_GRIP.x, BOW_GRIP.y), 'grip');
	// The game's own guess (no lassos given) finds the same string.
	const guess = bowParts();
	assert.equal(guess.at(262, 300), 'head');
	assert.equal(guess.at(120, 330), 'haft');
	// Other weapons keep their words.
	assert.equal(S.partName('sword', 'head'), 'head');
	assert.equal(S.partName('bow', 'haft'), 'body');
});

test('bow stats see the string as the head part, grip as grip, the rest haft', () => {
	const { bins } = bowParts().profile();
	const area = (part) => bins.filter((b) => b.part === part).reduce((t, b) => t + b.area, 0);
	assert.ok(area('head') > 0 && area('haft') > area('head') && area('grip') > 0);
});

test('a sword with a head lasso: the loop is the head, grip is the ring, the rest haft', () => {
	const grip = S.findGrip(P.swordOutline(), RING);
	const r = S.partsFromLassos(P.swordOutline(), grip, { head: [loopAround(150, 90, 240, 300)], grip: [loopAround(150, 500, 240, 580)] }, { type: 'sword' });
	assert.equal(r.at(195, 200), 'head');
	assert.equal(r.at(195, 380), 'haft');
	assert.equal(r.at(195, 540), 'grip');
	assert.equal(r.nameAt(195, 200), 'head');
	// Priority: a head loop over the hand does not take the grip.
	const over = S.partsFromLassos(P.swordOutline(), grip, { head: [loopAround(150, 90, 240, 600)], grip: [loopAround(150, 500, 240, 580)] }, { type: 'sword' });
	assert.equal(over.at(195, 520), 'grip');
	assert.equal(over.at(195, 300), 'head');
});

test('an open (unclosed) drawn loop closes itself', () => {
	// Three quarters round the string, never reaching back to the start.
	const open = [{ x: 246, y: 120 }, { x: 280, y: 120 }, { x: 280, y: 540 }, { x: 246, y: 540 }, { x: 246, y: 200 }];
	const loop = S.lassoLoop(open);
	assert.ok(loop && loop.length === 5);
	assert.ok(loop.every((p) => Number.isInteger(p[0]) && Number.isInteger(p[1])));
	assert.equal(bowParts({ head: [loop], grip: [] }).at(262, 300), 'head');
	// A scribble that holds nothing is no loop.
	assert.equal(S.lassoLoop([{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 30, y: 10 }]), null);
	// Another loop for the same part adds to it.
	const two = bowParts({ head: [loopAround(246, 120, 280, 300), loopAround(246, 280, 280, 540)], grip: [] });
	assert.equal(two.at(262, 200), 'head');
	assert.equal(two.at(262, 450), 'head');
});

test('old band records convert to lassos and give the same parts', () => {
	for (const [name, make] of [['sword', P.swordOutline], ['axe', P.axeOutline], ['mace', P.maceOutline], ['spear', P.spearOutline]]) {
		const grip = S.findGrip(make(), RING);
		const a = S.analyse(make(), grip);
		const old = S.partBands(a, S.PX_PER_M, { gripEnd: 0.3, headStart: 0.62, gripTilt: 0, headTilt: 0.25 });
		const up = S.upgradeBands(a, old, S.PX_PER_M, name);
		assert.ok(up.lassos.head.length && up.lassos.grip.length, name);
		let checked = 0, diff = 0;
		for (let i = 1; i < 40; i++) {
			const v = a.vMin + (i / 40) * a.L;
			const row = a.local.map((q) => q.u);
			const u0 = Math.min(...row), u1 = Math.max(...row);
			for (let k = 0; k < 9; k++) {
				const u = u0 + ((k + 0.5) / 9) * (u1 - u0);
				if (!S.pointInPolygon({ x: u, y: v }, a.local.map((q) => ({ x: q.u, y: q.v })))) continue;
				// Skip the thin strip next to a seam where rounding to whole pixels may tip it.
				const h = S.seamLine(a, old, 'head'), g = S.seamLine(a, old, 'grip');
				if (Math.abs(v - (h.v0 + h.k * (u - h.u0))) < 2 || Math.abs(v - (g.v0 + g.k * (u - g.u0))) < 2) continue;
				checked++;
				if (S.partOf(a, old, u, v) !== S.partOf(a, up, u, v)) diff++;
			}
		}
		assert.ok(checked > 50, `${name} sampled`);
		assert.equal(diff, 0, `${name}: converted lassos disagree with old seams`);
		// Length-band lookups too (no tilt): partAt with the analysis.
		const flat = S.partBands(a, S.PX_PER_M, { gripEnd: 0.3, headStart: 0.62, gripTilt: 0, headTilt: 0 });
		const upFlat = S.upgradeBands(a, flat, S.PX_PER_M, name);
		for (const t of [0.05, 0.2, 0.45, 0.8, 0.95]) assert.equal(S.partAt(t, upFlat, a), S.partAt(t, flat), `${name} t=${t}`);
		// Carried over: the old numbers stay, so nothing else that reads them moves.
		assert.equal(up.headStart, old.headStart);
	}
});

test('a drawn-freehand old seam converts to lassos too', () => {
	const a = S.analyse(warScythe(), WAR_RING);
	const flat = S.partBands(a, S.PX_PER_M);
	const v = a.vMin + 0.72 * a.L;
	const runs = [];
	for (let u = -200; u < 200; u += 1) if (S.pointInPolygon({ x: u, y: v }, a.local.map((q) => ({ x: q.u, y: q.v })))) runs.push(u);
	const stick = runs.filter((u) => Math.abs(u - a.center[Math.floor(0.3 * a.BINS)]) < 30);
	const c = stick.reduce((t, u) => t + u, 0) / stick.length;
	const old = S.partBands(a, S.PX_PER_M, { ...flat, headStart: 0.72, headPath: [[c - 14, v], [c + 14, v]] });
	const up = S.upgradeBands(a, old, S.PX_PER_M, 'scythe');
	assert.equal(S.partOf(a, up, c, v + 10), 'head');
	assert.equal(S.partOf(a, up, c, v - 10), 'haft');
	const sum = (b) => S.partProfile(a, S.PX_PER_M, b).bins.reduce((t, x) => t + x.area, 0);
	assert.ok(Math.abs(sum(up) - sum(old)) / sum(old) < 0.06);
});

test('lassos are kept compact and round-trip through JSON', () => {
	const l = bowParts().lassos;
	const back = S.partBands(bowParts().analysis, S.PX_PER_M, JSON.parse(JSON.stringify(bowParts().bands)));
	assert.deepEqual(back.lassos, l);
	assert.ok(JSON.stringify(l).length < 400);
	for (const part of ['head', 'grip']) for (const loop of l[part]) for (const p of loop) assert.ok(Number.isInteger(p[0]) && Number.isInteger(p[1]));
});

test('bow parts forge to their own depths: string a cord, grip fuller than body', () => {
	assert.ok(S.partThickness('bow', 'head') < S.partThickness('bow', 'haft') / 3);
	const r = S.partThickness('bow', 'grip') / S.partThickness('bow', 'haft');
	assert.ok(r >= 1.3 && r <= 1.5);
	assert.equal(S.partThickness('sword', 'head'), S.partThickness('sword', 'grip'));
	assert.equal(S.partDepthMul('bow', 'haft', 0.066), 1);
	assert.ok(S.partDepthMul('bow', 'head', 0.066) < 0.1);
	assert.ok(Math.abs(S.partDepthMul('bow', 'head', 0.066) * 0.066 - S.BOW_STRING_DEPTH) < 1e-9);
	assert.equal(S.partDepthMul('sword', 'head', 0.02), 1);
	// The string run, however wide it was circled, is found as its own narrow run.
	const { analysis: a, bands } = bowParts({ head: [loopAround(150, 120, 280, 540)], grip: [] });
	const run = S.partRunAt(a, bands, 'head', ...S.sheetToLocal(a, [262, 300]));
	assert.ok(run && run.w > 0);
});

test('exact lassoing: a grip loop round the limb\'s middle leaves the tip near the hand as body', () => {
	const a = S.analyse(P.bowOutline(), BOW_GRIP);
	const guess = S.defaultLassos(a, S.PX_PER_M, 'bow');
	assert.deepEqual(guess.auto, { head: true, grip: true });
	const band = loopAround(100, 300, 200, 400);
	const r = bowParts({ ...guess, grip: [band], auto: { head: true, grip: false } });
	assert.equal(r.lassos.auto.grip, false);
	let inBand = 0;
	for (const p of P.bowOutline()) {
		const inside = p.x < 200 && p.y >= 300 && p.y <= 400;
		const part = r.at(p.x, p.y);
		if (inside) { inBand++; assert.equal(part, 'grip', `(${p.x},${p.y}) circled`); }
		else assert.notEqual(part, 'grip', `(${p.x},${p.y}) not circled`);
	}
	assert.ok(inBand > 5);
	assert.equal(r.at(205, 582), 'haft');
});

test('cleared grip stays empty: no grip area, no NaN, hand numbers sane', () => {
	const r = bowParts({ head: [], grip: [], auto: { head: false, grip: false } });
	assert.equal(r.lassos.grip.length, 0);
	const { bins } = r.profile();
	assert.equal(bins.filter((b) => b.part === 'grip').reduce((t, b) => t + b.area, 0), 0);
	assert.ok(Number.isFinite(r.bands.gripEnd) && Number.isFinite(r.bands.headStart));
	assert.equal(r.at(BOW_GRIP.x, BOW_GRIP.y), 'haft');
	const sw = S.partsFromLassos(P.swordOutline(), S.findGrip(P.swordOutline(), RING), { head: [], grip: [] }, { type: 'sword' });
	assert.ok(Number.isFinite(sw.bands.gripEnd) && Number.isFinite(sw.bands.headStart));
	assert.equal(sw.at(195, 200), 'haft');
});

test('default loops are a pre-fill: flagged auto, dropped by clean when emptied, old seams are player-made', () => {
	const a = S.analyse(P.bowOutline(), BOW_GRIP);
	const guess = S.defaultLassos(a, S.PX_PER_M, 'bow');
	assert.deepEqual(S.cleanLassos(guess).auto, { head: true, grip: true });
	// Removing every loop of a part drops its flag.
	assert.deepEqual(S.cleanLassos({ ...guess, head: [] }).auto, { head: false, grip: true });
	// A tap/undo can take a default loop off (nothing is locked).
	const taken = bowParts({ ...guess, grip: [], auto: { head: true, grip: false } });
	assert.equal(taken.lassos.grip.length, 0);
	// Player's string loop replaces the default string.
	const own = [[250, 130], [275, 130], [275, 520], [250, 520]];
	const mine = bowParts({ head: [own], grip: guess.grip, auto: { head: false, grip: true } });
	assert.equal(mine.lassos.head.length, 1);
	// Old seam records count as player-made.
	const up = S.upgradeBands(S.analyse(P.swordOutline(), S.findGrip(P.swordOutline(), RING)), { gripEnd: 0.2, headStart: 0.7, gripTilt: 0, headTilt: 0 }, S.PX_PER_M, 'sword');
	assert.deepEqual(up.lassos.auto, { head: false, grip: false });
	assert.ok(up.lassos.head.length && up.lassos.grip.length);
});

console.log(process.exitCode ? `${passed} passed, some failed` : `${passed} passed`);

// Where a weapon cuts: the edge follows the drawing, whichever way it faces.
const edgeOf = (o, type) => { const a = S.analyse(o, P.PRESET_GRIP); return S.cuttingEdge(a, S.partBands(a), type); };
test('cutting edge: an axe or scythe cuts on the side its blade is on', () => {
	assert.equal(edgeOf(P.axeOutline(), 'axe').side, 1);
	assert.equal(edgeOf(flipX(P.axeOutline()), 'axe').side, -1);
	assert.equal(edgeOf(P.scytheOutline(), 'scythe').side, -1);
	assert.equal(edgeOf(flipX(P.scytheOutline()), 'scythe').side, 1);
});
test('cutting edge: a sickle cuts on the inside of its curve', () => {
	const e = edgeOf(P.sickleOutline(), 'scythe'), f = edgeOf(flipX(P.sickleOutline()), 'scythe');
	assert.equal(e.side, -f.side);
	assert.notEqual(e.side, 0);
});
test('cutting edge: a straight sword and a spear cut on both sides, a mace on none', () => {
	assert.equal(edgeOf(P.swordOutline(), 'sword').edges.length, 2);
	assert.equal(edgeOf(P.spearOutline(), 'spear').edges.length, 2);
	assert.equal(edgeOf(P.maceOutline(), 'blunt'), null);
});
