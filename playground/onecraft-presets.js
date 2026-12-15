// OneCraft — preset outlines (opponents, the intro ghost sword, tests).
// Pure data builders, no DOM. Sheet pixels: x right, y down, weapon tip up.
// Every preset is drawn on a 390 × 620 sheet with the hand at (195, 520).

export const SHEET = { w: 390, h: 620 };
export const PRESET_GRIP = { x: 195, y: 520 };

// Closed outline from a width profile. rows run bottom → top:
// { y, l, r } are distances left/right of cx (r defaults to l).
export function profile(cx, rows) {
	const right = rows.map((q) => ({ x: cx + (q.r ?? q.l), y: q.y }));
	const left = rows.map((q) => ({ x: cx - q.l, y: q.y })).reverse();
	const out = [];
	for (const p of [...right, ...left]) {
		const last = out[out.length - 1];
		if (!last || Math.hypot(last.x - p.x, last.y - p.y) > 0.01) out.push(p);
	}
	if (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) < 0.01) out.pop();
	return out;
}

// Thick polyline → closed outline. halfW is a number or (t 0..1) => number.
export function ribbon(center, halfW) {
	const left = [], right = [];
	const n = center.length;
	for (let i = 0; i < n; i++) {
		const a = center[Math.max(0, i - 1)];
		const b = center[Math.min(n - 1, i + 1)];
		let tx = b.x - a.x, ty = b.y - a.y;
		const l = Math.hypot(tx, ty) || 1;
		tx /= l; ty /= l;
		const w = typeof halfW === 'function' ? halfW(i / (n - 1)) : halfW;
		right.push({ x: center[i].x - ty * w, y: center[i].y + tx * w });
		left.push({ x: center[i].x + ty * w, y: center[i].y - tx * w });
	}
	return [...right, ...left.reverse()];
}

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i / (n - 1), i));

export function swordOutline() {
	return profile(195, [
		{ y: 572, l: 13 }, { y: 556, l: 13 }, { y: 550, l: 8 }, { y: 488, l: 8 },
		{ y: 484, l: 48 }, { y: 468, l: 48 }, { y: 462, l: 15 }, { y: 150, l: 14 }, { y: 92, l: 0 },
	]);
}

export function axeOutline() {
	return profile(195, [
		{ y: 575, l: 9 }, { y: 232, l: 8 }, { y: 225, l: 8, r: 30 }, { y: 200, l: 10, r: 66 },
		{ y: 165, l: 12, r: 86 }, { y: 120, l: 12, r: 88 }, { y: 104, l: 10, r: 60 }, { y: 98, l: 8, r: 8 }, { y: 86, l: 7 },
	]);
}

export function maceOutline() {
	const ball = range(13, (t) => {
		const y = 255 - t * 130;
		const dy = y - 190;
		return { y, l: Math.max(7, Math.sqrt(Math.max(0, 62 * 62 - dy * dy))) };
	});
	return profile(195, [{ y: 578, l: 11 }, { y: 560, l: 11 }, { y: 554, l: 7 }, { y: 262, l: 7 }, ...ball, { y: 122, l: 0 }]);
}

export function spearOutline() {
	return profile(195, [
		{ y: 580, l: 6 }, { y: 182, l: 6 }, { y: 176, l: 12 }, { y: 158, l: 19 }, { y: 118, l: 15 }, { y: 58, l: 0 },
	]);
}

export function staffOutline() {
	return profile(195, [
		{ y: 598, l: 4 }, { y: 592, l: 9 }, { y: 80, l: 9 }, { y: 70, l: 5 },
	]);
}

export function scytheOutline() {
	const shaft = range(20, (t) => ({ x: 195, y: 584 - t * 470 }));
	const blade = range(18, (t) => {
		// Quadratic curve from the shaft top out to the left and down.
		const p0 = { x: 195, y: 114 }, c = { x: 110, y: 60 }, p1 = { x: 30, y: 168 };
		const s = 1 - t;
		return { x: s * s * p0.x + 2 * s * t * c.x + t * t * p1.x, y: s * s * p0.y + 2 * s * t * c.y + t * t * p1.y };
	}).slice(1);
	const line = [...shaft, ...blade];
	const nShaft = shaft.length / line.length;
	return ribbon(line, (t) => (t < nShaft ? 7 : 7 + 12 * Math.sin(Math.min(1, (t - nShaft) / (1 - nShaft)) * Math.PI) * 1.1));
}

export function sickleOutline() {
	// A banana-curved blade on a short handle: all bend, no head.
	const line = range(30, (t) => {
		const a = -Math.PI / 2 - 0.15 + t * 1.6;
		return t < 0.25
			? { x: 195, y: 580 - t * 4 * 150 }
			: { x: 195 + 170 * (1 - Math.cos((t - 0.25) / 0.75 * 1.3)), y: 430 - 300 * Math.sin((t - 0.25) / 0.75 * 1.3) };
	});
	return ribbon(line, (t) => (t < 0.25 ? 8 : 8 + 10 * Math.sin(((t - 0.25) / 0.75) * Math.PI)));
}

export function squiggleOutline() {
	const line = range(60, (t) => ({ x: 195 + 70 * Math.sin(t * Math.PI * 5), y: 585 - t * 500 }));
	return ribbon(line, 9);
}

// ---- Reading tests: thin curls and rings on a rod (wands) against solid
// heads (maces). Added to pin down "a Mace needs real mass".

// A thin rod topped by a loose spiral curl: a ribbon that winds in to a small
// loop, several times the shaft's width but hollow (thin ribbon, no mass).
export function spiralWandOutline() {
	const shaft = range(14, (t) => ({ x: 195, y: 580 - t * 260 }));
	const R = 24.7, turns = 1.17, rend = 7.7, top = 331;
	const spiral = range(40, (t) => {
		const ang = -Math.PI / 2 + t * Math.PI * 2 * turns;
		const r = R + (rend - R) * t;
		return { x: 195 + r * Math.cos(ang), y: top - R + r * Math.sin(ang) };
	}).slice(1);
	const line = [...shaft, ...spiral];
	const nShaft = shaft.length / line.length;
	return ribbon(line, (t) => (t < nShaft ? 4.7 : Math.max(0.6, 4.4 * (1 - 0.85 * ((t - nShaft) / (1 - nShaft))))));
}

// A thin rod topped by an open ring of ribbon (a loop, hollow in the middle).
export function ringWandOutline() {
	const shaft = range(14, (t) => ({ x: 195, y: 580 - t * 260 }));
	const R = 21, top = 320;
	const ring = range(30, (t) => {
		const ang = Math.PI / 2 + t * Math.PI * 2;
		return { x: 195 + R * Math.cos(ang), y: top - R - R * Math.sin(ang) };
	}).slice(1);
	const line = [...shaft, ...ring];
	const nShaft = shaft.length / line.length;
	return ribbon(line, (t) => (t < nShaft ? 4.7 : 3));
}

// A rod with a small solid knob (a wand's orb): not a mace.
export function knobStaffOutline() {
	const orb = range(15, (t) => {
		const y = 158 - 28 + (1 - t) * 56;
		return { y, l: Math.max(9, Math.sqrt(Math.max(0, 28 * 28 - (y - 128) ** 2))) };
	});
	return profile(195, [{ y: 590, l: 9 }, { y: 158, l: 9 }, ...orb, { y: 98, l: 0 }]);
}

// A hammer: a solid rectangular block, wide on both sides of the handle.
export function hammerOutline() {
	return profile(195, [
		{ y: 578, l: 9 }, { y: 250, l: 9 }, { y: 246, l: 48 }, { y: 150, l: 48 }, { y: 146, l: 0 },
	]);
}

// A spiked ball on a thin rod: a modest head (~3.5x the shaft) but solid.
export function spikedMaceOutline() {
	const rows = [{ y: 578, l: 7 }, { y: 262, l: 7 }];
	const cy = 215, rad = 25;
	for (let i = 0; i <= 14; i++) {
		const y = cy + rad - (i / 14) * 2 * rad;
		const base = Math.sqrt(Math.max(0, rad * rad - (y - cy) ** 2));
		// Short spikes stud the surface.
		rows.push({ y, l: Math.max(7, base + (i % 3 === 1 ? 3 : 0)) });
	}
	rows.push({ y: cy - rad - 3, l: 0 });
	return profile(195, rows);
}

// A bow drawn in one stroke: a thick curved limb that bellies out to the
// left, and a thin straight string strip on the right joined to the limb at
// the top, with a small gap at the bottom where the limb ends below the
// string. The hand sits on the limb near its bottom end.
export function bowOutline() {
	const p0 = { x: 215, y: 575 }, c = { x: 40, y: 340 }, p1 = { x: 262, y: 100 };
	const n = 26, w = 12;
	const centre = range(n, (t) => {
		const s = 1 - t;
		return { x: s * s * p0.x + 2 * s * t * c.x + t * t * p1.x, y: s * s * p0.y + 2 * s * t * c.y + t * t * p1.y };
	});
	const outer = [], inner = [];
	centre.forEach((q, i) => {
		const a = centre[Math.max(0, i - 1)], b = centre[Math.min(n - 1, i + 1)];
		let tx = b.x - a.x, ty = b.y - a.y;
		const l = Math.hypot(tx, ty) || 1;
		tx /= l; ty /= l;
		outer.push({ x: q.x + ty * w, y: q.y - tx * w });
		inner.push({ x: q.x - ty * w, y: q.y + tx * w });
	});
	// Where the limb's inner edge meets the string's left edge (x = 258).
	let k = inner.findIndex((q) => q.x >= 258);
	if (k < 1) k = inner.length - 1;
	const f = (258 - inner[k - 1].x) / (inner[k].x - inner[k - 1].x || 1);
	const joint = { x: 258, y: inner[k - 1].y + f * (inner[k].y - inner[k - 1].y) };
	return [
		...outer,
		{ x: 266, y: 92 }, { x: 266, y: 545 }, { x: 258, y: 545 }, joint,
		...inner.slice(0, k).reverse(),
	];
}

export const PRESETS = {
	sword: { name: 'Old Reliable', type: 'sword', outline: swordOutline, colours: { head: 'iron', haft: 'iron', grip: 'bone' } },
	axe: { name: 'Woodsman’s Regret', type: 'axe', outline: axeOutline, colours: { head: 'iron', haft: 'bronze', grip: 'bone' } },
	blunt: { name: 'Knuckle Moon', type: 'blunt', outline: maceOutline, colours: { head: 'obsidian', haft: 'iron', grip: 'bronze' } },
	spear: { name: 'Long Goodbye', type: 'spear', outline: spearOutline, colours: { head: 'bronze', haft: 'bone', grip: 'iron' } },
	oddity: { name: 'The Wobble', type: 'oddity', outline: squiggleOutline, colours: { head: 'gold', haft: 'bone', grip: 'gold' } },
};
