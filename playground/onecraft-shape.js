// OneCraft — shape analysis for one-stroke weapon outlines.
// Pure functions only (no DOM, no three.js) so they can be tested in Node.
// Coordinates are sheet pixels unless noted: x right, y down.

export const TYPES = {
	sword: { label: 'Sword', verb: 'SLASH!', style: 'Slashes', blade: true, mult: 1.1 },
	axe: { label: 'Axe', verb: 'CHOP!', style: 'Chops', blade: true, mult: 1.15 },
	blunt: { label: 'Mace', verb: 'SMASH!', style: 'Smashes', blade: false, mult: 1.1 },
	spear: { label: 'Spear', verb: 'THRUST!', style: 'Thrusts', blade: true, mult: 1.2 },
	scythe: { label: 'Scythe', verb: 'HOOK!', style: 'Hooks', blade: true, mult: 1.05 },
	// Ranged: these keep their distance and shoot (see FIGHT.ranged).
	staff: { label: 'Magic wand', verb: 'ZAP!', style: 'Casts bolts', blade: false, mult: 0.85, ranged: 'bolt' },
	bow: { label: 'Bow', verb: 'TWANG!', style: 'Shoots arrows', blade: false, mult: 0.95, ranged: 'arrow' },
	gun: { label: 'Gun', verb: 'BANG!', style: 'Fires shots', blade: false, mult: 1.0, ranged: 'bullet' },
	oddity: { label: 'Oddity', verb: 'WHAT?!', style: 'Wild swings', blade: false, mult: 0.9 },
};

// Thickness of the forged piece, metres. Blades are thin, blunt heads puffy.
const THICKNESS = { sword: 0.012, axe: 0.02, blunt: 0.026, spear: 0.012, scythe: 0.01, staff: 0.022, bow: 0.012, gun: 0.03, oddity: 0.015 };

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function pathLength(pts, closed = false) {
	let l = 0;
	for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
	if (closed && pts.length > 2) l += dist(pts[pts.length - 1], pts[0]);
	return l;
}

// Evenly spaced points along a polyline (closed adds the return segment).
export function resample(pts, n, closed = true) {
	if (pts.length < 2) return pts.slice();
	const src = closed ? [...pts, pts[0]] : pts;
	const total = pathLength(src);
	if (total <= 0) return Array.from({ length: n }, () => ({ x: pts[0].x, y: pts[0].y }));
	const step = total / (closed ? n : n - 1);
	const out = [{ x: src[0].x, y: src[0].y }];
	let acc = 0;
	for (let i = 1; i < src.length && out.length < n; i++) {
		let a = src[i - 1];
		const b = src[i];
		let seg = dist(a, b);
		while (acc + seg >= step && out.length < n) {
			const t = (step - acc) / seg;
			const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
			out.push(p);
			seg = dist(p, b);
			a = p;
			acc = 0;
		}
		acc += seg;
	}
	while (out.length < n) out.push({ ...src[src.length - 1] });
	return out;
}

// Light smoothing that keeps corners readable.
export function smooth(pts, passes = 2, closed = true) {
	let p = pts;
	for (let k = 0; k < passes; k++) {
		p = p.map((q, i) => {
			if (!closed && (i === 0 || i === p.length - 1)) return q;
			const a = p[(i - 1 + p.length) % p.length];
			const c = p[(i + 1) % p.length];
			return { x: (a.x + 2 * q.x + c.x) / 4, y: (a.y + 2 * q.y + c.y) / 4 };
		});
	}
	return p;
}

export function signedArea(pts) {
	let s = 0;
	for (let i = 0; i < pts.length; i++) {
		const a = pts[i];
		const b = pts[(i + 1) % pts.length];
		s += a.x * b.y - b.x * a.y;
	}
	return s / 2;
}

export function centroid(pts) {
	let cx = 0, cy = 0, a = 0;
	for (let i = 0; i < pts.length; i++) {
		const p = pts[i];
		const q = pts[(i + 1) % pts.length];
		const f = p.x * q.y - q.x * p.y;
		cx += (p.x + q.x) * f;
		cy += (p.y + q.y) * f;
		a += f;
	}
	if (Math.abs(a) < 1e-6) return { x: pts[0].x, y: pts[0].y };
	return { x: cx / (3 * a), y: cy / (3 * a) };
}

export function bounds(pts) {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const p of pts) {
		x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
		x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
	}
	return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

export function pointInPolygon(p, pts) {
	let inside = false;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const a = pts[i];
		const b = pts[j];
		if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
	}
	return inside;
}

export function distanceToPolygon(p, pts) {
	let best = Infinity;
	for (let i = 0; i < pts.length; i++) {
		const a = pts[i];
		const b = pts[(i + 1) % pts.length];
		const dx = b.x - a.x, dy = b.y - a.y;
		const l2 = dx * dx + dy * dy || 1;
		let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
		t = Math.max(0, Math.min(1, t));
		best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
	}
	return best;
}

function segmentsCross(a, b, c, d) {
	const o = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
	const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
	return d1 * d2 < 0 && d3 * d4 < 0;
}

export function countSelfCrossings(pts) {
	let n = 0;
	const m = pts.length;
	for (let i = 0; i < m; i++) {
		const a = pts[i], b = pts[(i + 1) % m];
		for (let j = i + 2; j < m; j++) {
			if (i === 0 && j === m - 1) continue;
			if (segmentsCross(a, b, pts[j], pts[(j + 1) % m])) n++;
		}
	}
	return n;
}

// Mirror mode: the player draws one half; reflect it across the fold.
// Points that stray over the fold are clamped back onto the drawn side.
export function mirrorOutline(stroke, foldX) {
	if (stroke.length < 2) return stroke.slice();
	let side = 0;
	for (const p of stroke) side += p.x - foldX;
	const sgn = side < 0 ? -1 : 1;
	const pts = stroke.map((p) => ({ x: sgn > 0 ? Math.max(foldX, p.x) : Math.min(foldX, p.x), y: p.y }));
	// Snap both ends onto the fold so the halves join cleanly.
	pts[0] = { x: foldX, y: pts[0].y };
	pts[pts.length - 1] = { x: foldX, y: pts[pts.length - 1].y };
	const mirrored = pts.slice(1, -1).reverse().map((p) => ({ x: 2 * foldX - p.x, y: p.y }));
	return [...pts, ...mirrored];
}

// Close a free stroke. Returns null if the gap is too wide to close fairly.
export function closeStroke(stroke, maxGap) {
	if (stroke.length < 8) return null;
	const gap = dist(stroke[0], stroke[stroke.length - 1]);
	if (gap > maxGap) return null;
	return stroke.slice();
}

// The hand ring: the part of the outline passing through the ring is the
// grip. Returns the grip point (mean of the outline inside the ring, nudged
// to the middle of the handle) or null when the outline misses the ring.
export function findGrip(outline, ring) {
	const pts = resample(outline, 400, true);
	const hits = pts.filter((p) => dist(p, ring) <= ring.r);
	if (hits.length < 2) return null;
	let x = 0, y = 0;
	for (const p of hits) { x += p.x; y += p.y; }
	return { x: x / hits.length, y: y / hits.length };
}

// Filled length of a horizontal scanline v through a polygon in (u, v).
function scanFill(local, v) {
	const xs = [];
	for (let i = 0; i < local.length; i++) {
		const a = local[i], b = local[(i + 1) % local.length];
		if (a.v > v !== b.v > v) xs.push(a.u + ((v - a.v) / (b.v - a.v)) * (b.u - a.u));
	}
	xs.sort((p, q) => p - q);
	let s = 0;
	for (let i = 0; i + 1 < xs.length; i += 2) s += xs[i + 1] - xs[i];
	return s;
}

// The solid runs a scanline crosses at height v: [[from, to], ...].
function scanRuns(local, v) {
	const xs = [];
	for (let i = 0; i < local.length; i++) {
		const a = local[i], b = local[(i + 1) % local.length];
		if (a.v > v !== b.v > v) xs.push(a.u + ((v - a.v) / (b.v - a.v)) * (b.u - a.u));
	}
	xs.sort((p, q) => p - q);
	const runs = [];
	for (let i = 0; i + 1 < xs.length; i += 2) runs.push([xs[i], xs[i + 1]]);
	return runs;
}

// Builds the weapon frame: origin at the grip, +v along the weapon toward
// the tip, u across it. Returns profile data used for typing and 3D.
export function analyse(outline, grip, opts = {}) {
	const pts = resample(outline, 220, true);
	// The tip: the far end of the weapon from the grip. Not just the one
	// farthest point: a wide symmetric head (a double axe) has two far wing
	// tips, and picking one tilts the whole weapon. Average every point
	// nearly as far, so the axis runs up the middle.
	let far = 0, tip0 = pts[0];
	for (const p of pts) { const d = dist(p, grip); if (d > far) { far = d; tip0 = p; } }
	far = far || 1;
	// Points nearly as far as the farthest. If they spread wide (a flat or
	// two-winged head, like a double axe), the tip is between the two ends
	// of that spread, not one wing tip; that would tilt the whole weapon.
	const near = pts.filter((p) => dist(p, grip) >= far * 0.9);
	let ea = tip0, eb = tip0, spread = 0;
	for (const a of near) for (const b of near) { const d = dist(a, b); if (d > spread) { spread = d; ea = a; eb = b; } }
	const aim = spread > far * 0.3 ? { x: (ea.x + eb.x) / 2, y: (ea.y + eb.y) / 2 } : tip0;
	let ax = { x: aim.x - grip.x, y: aim.y - grip.y };
	// A mirrored drawing is symmetric about the vertical fold: that's the axis.
	if (opts.mirror) ax = { x: 0, y: aim.y < grip.y ? -1 : 1 };
	const al = Math.hypot(ax.x, ax.y) || 1;
	ax = { x: ax.x / al, y: ax.y / al };
	// Reach is the farthest the outline gets along that axis.
	far = 1;
	for (const p of pts) far = Math.max(far, (p.x - grip.x) * ax.x + (p.y - grip.y) * ax.y);
	let tip = pts[0], best = -Infinity;
	for (const p of pts) {
		const d = (p.x - grip.x) * ax.x + (p.y - grip.y) * ax.y;
		if (d > best) { best = d; tip = p; }
	}
	const toLocal = (p) => {
		const dx = p.x - grip.x, dy = p.y - grip.y;
		return { u: dx * -ax.y + dy * ax.x, v: dx * ax.x + dy * ax.y };
	};
	const local = pts.map(toLocal);
	let vMin = Infinity;
	for (const q of local) vMin = Math.min(vMin, q.v);
	vMin = Math.min(vMin, 0);
	const L = far - vMin; // full length, pommel to tip
	const BINS = 28;
	const lo = new Array(BINS).fill(Infinity), hi = new Array(BINS).fill(-Infinity);
	// Dense sampling of the outline edges so every bin gets hits.
	const dense = resample(outline, 900, true).map(toLocal);
	for (const q of dense) {
		const b = Math.min(BINS - 1, Math.max(0, Math.floor(((q.v - vMin) / L) * BINS)));
		lo[b] = Math.min(lo[b], q.u);
		hi[b] = Math.max(hi[b], q.u);
	}
	for (let b = 0; b < BINS; b++) {
		if (!isFinite(lo[b])) { lo[b] = b ? lo[b - 1] : 0; hi[b] = b ? hi[b - 1] : 0; }
	}
	const width = lo.map((l, b) => Math.max(0, hi[b] - l));
	const center = lo.map((l, b) => (hi[b] + l) / 2);
	// Solid width per bin (scanline through the polygon) — a crescent blade
	// spans a wide bin but fills little of it.
	const fill = width.map((w, b) => Math.min(w, scanFill(local, vMin + ((b + 0.5) / BINS) * L)));
	const gripT = (0 - vMin) / L; // where the hand sits, 0..1 from pommel
	const gripBin = Math.min(BINS - 1, Math.max(0, Math.floor(gripT * BINS)));
	// Shaft width: the narrow part around and just above the hand.
	// A window either side of the hand: the ring often sits right against a
	// guard, so the narrowest nearby width is the real handle.
	const shaftBins = width.slice(Math.min(gripBin, Math.max(1, gripBin - 6)), Math.min(BINS, gripBin + 4));
	const shaftW = Math.max(4, Math.min(...shaftBins));
	let headStartBin = -1;
	for (let b = gripBin + 1; b < BINS; b++) {
		if (width[b] > shaftW * 2.1 && width[b] > 18) { headStartBin = b; break; }
	}
	const maxW = Math.max(...width);
	const headBins = headStartBin >= 0 ? width.slice(headStartBin) : [];
	const headW = headBins.length ? Math.max(...headBins) : shaftW;
	const headLen = headStartBin >= 0 ? (BINS - headStartBin) / BINS : 0;
	// How solidly the head fills its outline box (1 = solid, ~0.3 = crescent).
	let headFill = 1;
	if (headBins.length) {
		let f = 0, w = 0;
		for (let b = headStartBin; b < BINS; b++) { f += fill[b]; w += width[b]; }
		headFill = w ? f / w : 1;
	}
	// Asymmetry: how far the head's mass sits off the weapon's centre line.
	let asym = 0;
	if (headBins.length) {
		let s = 0, w = 0;
		for (let b = headStartBin; b < BINS; b++) { s += center[b] * width[b]; w += width[b]; }
		asym = Math.abs(s / (w || 1)) / (headW || 1);
	}
	// Two-sidedness: does the head stick out on both sides of the handle's
	// line (mace, hammer) or mostly one side (axe)? 1 = both, 0 = one.
	let twoSided = 0;
	if (headBins.length) {
		const c0 = center[Math.max(0, headStartBin - 1)];
		let left = 0, right = 0;
		for (let b = headStartBin; b < BINS; b++) {
			left = Math.max(left, c0 - lo[b] - shaftW / 2);
			right = Math.max(right, hi[b] - c0 - shaftW / 2);
		}
		const big = Math.max(left, right);
		if (big > shaftW * 0.8) twoSided = Math.max(0, Math.min(1, (Math.min(left, right) / big - 0.15) / 0.45));
	}
	let pk = -1;
	// Guard: a short wide bump right where the head starts, then narrower.
	let guard = false;
	// The bump can straddle a bin edge, so find its peak in the first bins.
	if (headStartBin >= 0) {
		pk = headStartBin;
		for (let b = headStartBin; b < Math.min(BINS, headStartBin + 3); b++) if (width[b] > width[pk]) pk = b;
		if (pk + 3 < BINS) {
			const after = (width[pk + 2] + width[pk + 3]) / 2;
			guard = width[pk] > after * 1.6 && headLen > 0.45;
		}
	}
	// Bend and wiggle of the centre line above the grip.
	const upper = center.slice(gripBin);
	const c0 = upper[0];
	const bend = Math.max(...upper.map((c) => Math.abs(c - c0))) / L;
	// A guard is meant to stick out, so wiggles are counted above it.
	const wigFrom = guard ? Math.max(1, pk + 2 - gripBin) : 1;
	let wiggles = 0, prev = 0;
	for (let b = wigFrom; b < upper.length; b++) {
		const d = upper[b] - upper[b - 1];
		if (Math.abs(d) < L * 0.025) continue;
		const s = Math.sign(d);
		if (prev && s !== prev) wiggles++;
		prev = s;
	}
	// Hook: a blade that hangs back down beside the haft (scythe, pick, war
	// scythe). Scanlines there cross two separate strands, the haft and the
	// hanging blade, with clear air between. A mace, hammer or axe head is
	// one solid strand at every height, however wide it is.
	// hookW is the hanging strand's widest run: a blade is wider than the
	// haft, a shepherd's crook curls back no wider than it.
	// Only strands that hang from above count: joined wide above, the bare
	// haft below. Guard wings swept up toward the tip are the other way up.
	let hookBins = 0, hookW = 0;
	const split = [];
	for (let b = 0; b < BINS; b++) {
		split.push(0);
		if (b <= gripBin) continue;
		const runs = scanRuns(local, vMin + ((b + 0.5) / BINS) * L);
		let gap = 0;
		for (let i = 1; i < runs.length; i++) gap = Math.max(gap, runs[i][0] - runs[i - 1][1]);
		if (runs.length >= 2 && gap > Math.max(shaftW * 1.5, L * 0.03)) {
			// The strand farthest from the handle line is the hanging one.
			const c = center[gripBin];
			const far = runs.reduce((m, r) => (Math.abs((r[0] + r[1]) / 2 - c) > Math.abs((m[0] + m[1]) / 2 - c) ? r : m));
			split[b] = far[1] - far[0];
		}
	}
	for (let b = 0; b < BINS; b++) {
		if (!split[b] || split[b - 1]) continue;
		let e = b;
		while (e + 1 < BINS && split[e + 1]) e++;
		const above = e + 1 < BINS ? width[e + 1] : 0;
		const below = width[b - 1] ?? 0;
		if (above > below * 1.3) {
			for (let k = b; k <= e; k++) hookW = Math.max(hookW, split[k]);
			hookBins += e - b + 1;
		}
		b = e;
	}
	const hook = hookBins / BINS;
	const crook = hook > 0 && hookW < shaftW * 1.5;
	const tipW = (width[BINS - 1] + width[BINS - 2]) / 2;
	const pointy = 1 - Math.min(1, tipW / (headW || 1));
	// Taper: how full the head stays over its top quarter, against its
	// widest. A spear's blade narrows to its point (low); a mace's lump or
	// a hammer's block stays full to the top (high), even when the very
	// end rounds off.
	let taper = 1;
	if (headBins.length >= 2) {
		const n = Math.max(1, Math.round(headBins.length / 4));
		const top = headBins.slice(-n);
		taper = top.reduce((t, w) => t + w, 0) / n / (headW || 1);
	}
	// Head solidity: how much of the head's width is one solid run, row by row
	// (fine scanlines up the head). A ball, block or spiked lump is one wide
	// run on every row (~0.75 to 1). A curl, spiral, ring or hook of thin
	// ribbon crosses as several short runs (~0.3 to 0.5): a hollow trim on the
	// rod, not mass. 1 when there is no head.
	let headSolidity = 1;
	if (headBins.length) {
		const v0 = vMin + (headStartBin / BINS) * L, rows = 36;
		let sum = 0, n = 0;
		for (let i = 0; i < rows; i++) {
			const runs = scanRuns(local, v0 + ((i + 0.5) / rows) * (vMin + L - v0));
			let best = 0;
			for (const r of runs) best = Math.max(best, r[1] - r[0]);
			sum += Math.min(1, best / (headW || 1));
			n++;
		}
		headSolidity = n ? sum / n : 1;
	}
	return {
		headSolidity,
		pts, local, grip, tip, axis: ax, far, L, vMin, BINS, width, center, fill, mirror: !!opts.mirror,
		gripT, shaftW, headStartBin, headStartT: headStartBin >= 0 ? headStartBin / BINS : 1,
		headW, headLen, headFill, maxW, asym, twoSided, hook, hookW, crook, bend, wiggles, guard, pointy, taper,
		aspect: L / (maxW || 1), crossings: countSelfCrossings(resample(outline, 90, true)),
	};
}

// Ranks weapon types for a shape. Returns [{type, score}] best first.
export function classify(a) {
	const s = {};
	const hw = a.headW / a.L;
	const hasHead = a.headLen > 0;
	const thin = Math.max(0, 0.72 - a.headFill); // crescent-ness of the head
	const sym = 1 - Math.min(1, a.asym * 2.5);
	s.sword = a.headLen * 1.6 + sym * 0.6 + (a.guard ? 0.8 : 0) + a.pointy * 0.3 - hw * 1.2 - thin * 2 - a.wiggles * 0.4 - a.bend * 4;
	// A head that sticks out on both sides is a mace or hammer, not an axe.
	// A hanging blade is a scythe's, even when a spike on the other side
	// makes the head two-sided.
	const hook = a.crook ? 0 : Math.min(1, (a.hook || 0) * 5);
	// A curl no wider than the handle is a shepherd's crook: a staff.
	const crook = a.crook ? 1 : 0;
	const both = (a.twoSided || 0) * Math.min(1, hw * 6) * (1 - hook);
	s.axe = (hasHead ? Math.min(1.4, a.asym * 4) : 0) + (hasHead && a.headLen < 0.6 ? 0.5 : 0) + hw * 1.2 - thin * 4 - both * 1.4 - hook * 1.5;
	const taper = a.taper ?? 1;
	// Ribbon-like head: a thin curl, spiral, ring or loop on the rod has low
	// solidity (no single wide run). A mace needs real mass; this is a wand's
	// curl. 0 for solid heads (>= 0.62), 1 for clearly thin ones (<= 0.37).
	const ribbon = hasHead ? Math.max(0, Math.min(1, (0.62 - (a.headSolidity ?? 1)) / 0.25)) : 0;
	// Small head for its length, no point: a staff's knob or orb, not a mace.
	const knob = hasHead && hw < 0.13 && a.pointy < 0.4 && taper > 0.45 ? 1 : 0;
	s.blunt = (hasHead && a.headLen < 0.5 ? 0.7 : 0) + hw * 2.6 + sym * 0.5 - a.pointy * 0.8 - thin * 3 - a.asym * 1.5 + both * 1.1 - hook * 2.5
		- (hasHead ? Math.max(0, 0.55 - taper) * 3.2 : 0) - knob * 1.4
		// A curl that hangs back down beside the pole (a shepherd's crook) is
		// a hollow hook, not a solid lump: not a mace.
		- crook * 1.5
		- ribbon * 2.5;
	// A spear's head is a small blade that narrows to a point.
	s.spear = (hasHead && a.headLen < 0.32 ? 0.8 : 0) + Math.min(1, a.aspect / 9) * 0.8 + a.pointy * 0.7 - hw * 2 - thin * 2
		+ (hasHead && a.headLen < 0.4 ? (0.55 - taper) * 2.8 : 0);
	s.scythe = a.bend * 9 + (a.asym > 0.3 ? 0.4 : 0) + thin * 5 - a.wiggles * 0.35 + hook * 2.2;
	s.staff = (!hasHead ? 1.4 : 0) + Math.min(1, a.aspect / 10) * 0.6 - a.pointy * 0.8 - a.bend * 10 * (1 - crook) + crook * 2.6 + knob * 1.6 + ribbon * 1.6;
	s.oddity = Math.max(0, a.wiggles - 1) * 0.55 + a.crossings * 0.6 + (a.bend > 0.25 && a.wiggles >= 2 ? 0.8 : 0);
	// A mirrored drawing is the same on both sides: never a scythe.
	if (a.mirror) s.scythe = -9;
	// Bows and guns are told apart by the vision model, not by these rules.
	s.bow = -9;
	s.gun = -9;
	return Object.entries(s).map(([type, score]) => ({ type, score })).sort((x, y) => y.score - x.score);
}

// Best guess. Random scribbles are no longer their own type: every drawing
// is read as the closest real weapon (the oddity score is kept, but last).
// One-of-a-kind weapons are relics, matched by onecraft-oddities.js.
export function guessType(a) {
	const ranked = classify(a);
	return [...ranked.filter((r) => r.type !== 'oddity'), ...ranked.filter((r) => r.type === 'oddity')];
}

// Physical stats from the outline. Sheet pixels → metres via pxPerM.
export const DENSITY = { iron: 1, bronze: 1.05, gold: 1.4, obsidian: 0.8, bone: 0.6, wood: 0.45 };
export const PX_PER_M = 360;
// Sheet pixels per metre: a drawing that fills the sheet's height is about
// 1.7 m long, whatever the screen. Bigger drawings still make bigger weapons.
export const pxPerMFor = (sheet) => Math.max(240, Math.min(560, (sheet?.h || 620) / 1.72));

// Where each part sits along the weapon, 0 (pommel) → 1 (tip): the grip is a
// hand's width either side of the hand ring, the head starts where the
// outline widens (or the top 14% of a headless staff), the haft is between.
// A player's own seams (from dragging them in the forge) win, kept sane:
// the grip always holds the hand, and every part keeps a sliver.
export function partBands(a, pxPerM = PX_PER_M, custom = null) {
	if (custom && isFinite(custom.gripEnd) && isFinite(custom.headStart)) return clampBands(a, custom);
	const hand = 0.11 * pxPerM;
	const gripEnd = Math.min(1, (hand - a.vMin) / a.L);
	let headStart = a.headStartBin >= 0 ? a.headStartT : 0.86;
	headStart = Math.max(headStart, Math.min(gripEnd + 0.02, 0.95));
	return { gripEnd: Math.min(gripEnd, headStart), headStart, gripTilt: 0, headTilt: 0 };
}

export const MIN_PART = 0.03;
export const MAX_TILT = 0.9; // radians: seams can be drawn up to ~50° off square
export function clampBands(a, b) {
	const handT = Math.max(0, Math.min(1, -a.vMin / a.L));
	const gripEnd = Math.max(Math.min(handT + 0.03, 0.9), Math.min(b.gripEnd, 1 - 2 * MIN_PART));
	const headStart = Math.max(gripEnd + MIN_PART, Math.min(b.headStart, 1 - MIN_PART));
	const tilt = (x) => Math.max(-MAX_TILT, Math.min(MAX_TILT, Number(x) || 0));
	const path = (p) => (Array.isArray(p) && p.length >= 2 ? p.slice(0, 200).map(([u, v]) => [Math.round(u * 10) / 10, Math.round(v * 10) / 10]) : null);
	const out = { gripEnd, headStart, gripTilt: tilt(b.gripTilt), headTilt: tilt(b.headTilt) };
	// A seam the player drew freehand (u, v points in the weapon's frame).
	const hp = path(b.headPath), gp = path(b.gripPath);
	if (hp) out.headPath = hp;
	if (gp) out.gripPath = gp;
	return out;
}

// The drawn seams, carried on along their ends until they leave the
// weapon (but never across empty air): the lines that split the parts.
// A seam that wasn't drawn is its straight line, from edge to edge.
export function seamPaths(a, bands) {
	const out = {};
	let uMin = Infinity, uMax = -Infinity;
	for (const q of a.local) { uMin = Math.min(uMin, q.u); uMax = Math.max(uMax, q.u); }
	for (const which of ['head', 'grip']) {
		const drawn = bands[which === 'head' ? 'headPath' : 'gripPath'];
		if (!drawn) {
			const l = seamLine(a, bands, which);
			out[which] = [[uMin - 10, l.v0 + l.k * (uMin - 10 - l.u0)], [uMax + 10, l.v0 + l.k * (uMax + 10 - l.u0)]];
			continue;
		}
		const pts = drawn.map(([u, v]) => [u, v]);
		const poly = a.local.map((q) => ({ x: q.u, y: q.v }));
		const inPoly = (u, v) => pointInPolygon({ x: u, y: v }, poly);
		const grow = (from, prev) => {
			let dx = from[0] - prev[0], dy = from[1] - prev[1];
			const n = Math.hypot(dx, dy) || 1;
			dx /= n; dy /= n;
			const added = [];
			let [u, v] = from;
			for (let i = 0; i < 400 && inPoly(u, v); i++) { u += dx * 2; v += dy * 2; added.push([u, v]); }
			return added;
		};
		const back = pts.length > 2 ? pts[Math.min(3, pts.length - 1)] : pts[1];
		const fwd = pts.length > 2 ? pts[Math.max(0, pts.length - 4)] : pts[pts.length - 2];
		out[which] = [...grow(pts[0], back).reverse(), ...pts, ...grow(pts[pts.length - 1], fwd)];
	}
	return out;
}

// Parts painted onto a grid over the weapon: fill from the tip until the
// head seam stops it, from the pommel until the grip seam does; what's
// left is haft. A drawn seam that doesn't cut the weapon in two falls back
// to its straight line. Cells: 0 outside, 1 grip, 2 haft, 3 head.
const maskCache = new WeakMap();
export function partMask(a, bands) {
	const key = JSON.stringify([bands.gripEnd, bands.headStart, bands.gripTilt, bands.headTilt, bands.headPath, bands.gripPath]);
	let per = maskCache.get(a);
	if (!per) maskCache.set(a, (per = new Map()));
	if (per.has(key)) return per.get(key);
	let uMin = Infinity, uMax = -Infinity;
	for (const q of a.local) { uMin = Math.min(uMin, q.u); uMax = Math.max(uMax, q.u); }
	const cell = Math.max(1.5, a.L / 260);
	const W = Math.ceil((uMax - uMin) / cell) + 3, H = Math.ceil(a.L / cell) + 2;
	const u0 = uMin - cell, v0 = a.vMin - cell * 0.5;
	const cells = new Uint8Array(W * H);
	for (let j = 0; j < H; j++) {
		const v = v0 + (j + 0.5) * cell;
		for (const [r0, r1] of scanRuns(a.local, v)) {
			// Cells whose centre is inside the run.
			for (let i = Math.max(0, Math.ceil((r0 - u0) / cell - 0.5)); i <= Math.min(W - 1, Math.floor((r1 - u0) / cell - 0.5)); i++) cells[j * W + i] = 2;
		}
	}
	const build = (b) => {
		const paths = seamPaths(a, b);
		const wall = new Uint8Array(W * H);
		for (const which of ['head', 'grip']) {
			const p = paths[which];
			for (let k = 1; k < p.length; k++) {
				const [ua, va] = p[k - 1], [ub, vb] = p[k];
				const n = Math.ceil(Math.hypot(ub - ua, vb - va) / (cell * 0.5)) + 1;
				for (let s2 = 0; s2 <= n; s2++) {
					const i = Math.round((ua + ((ub - ua) * s2) / n - u0) / cell - 0.5), j = Math.round((va + ((vb - va) * s2) / n - v0) / cell - 0.5);
					for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]]) {
						const x = i + di, y = j + dj;
						if (x >= 0 && y >= 0 && x < W && y < H) wall[y * W + x] = which === 'head' ? 1 : 2;
					}
				}
			}
		}
		const out = new Uint8Array(cells);
		const fill = (start, part, stopAt) => {
			if (start < 0) return 0;
			const stack = [start];
			let n = 0;
			while (stack.length) {
				const c = stack.pop();
				if (out[c] !== 2 || wall[c] === stopAt) continue;
				out[c] = part;
				n++;
				const x = c % W, y = (c / W) | 0;
				if (x > 0) stack.push(c - 1);
				if (x < W - 1) stack.push(c + 1);
				if (y > 0) stack.push(c - W);
				if (y < H - 1) stack.push(c + W);
			}
			return n;
		};
		// The tip is the top row's middle inside cell; the pommel the bottom's.
		const edgeCell = (fromTop) => {
			for (let k = 0; k < H; k++) {
				const j = fromTop ? H - 1 - k : k;
				let best = -1, bd = Infinity;
				for (let i = 0; i < W; i++) if (cells[j * W + i]) { const d = Math.abs(i - W / 2); if (d < bd) { bd = d; best = j * W + i; } }
				if (best >= 0) return best;
			}
			return -1;
		};
		const total = cells.reduce((t, c) => t + (c ? 1 : 0), 0);
		const tip = edgeCell(true), pommel = edgeCell(false);
		const headN = fill(tip, 3, 1);
		const gripN = fill(pommel, 1, 2);
		return { out, ok: { head: out[pommel] !== 3 && headN < total * 0.97, grip: out[tip] !== 1 && gripN < total * 0.97 } };
	};
	let res = build(bands);
	// A drawn seam that leaked: use its straight line instead.
	if (!res.ok.head || !res.ok.grip) {
		const b = { ...bands };
		if (!res.ok.head) delete b.headPath;
		if (!res.ok.grip) delete b.gripPath;
		res = build(b);
	}
	const mask = { W, H, u0, v0, cell, cells: res.out };
	per.set(key, mask);
	return mask;
}

// A seam as a line in the weapon's own frame (u across, v along, sheet
// pixels): it crosses the weapon's middle at its t and leans by its tilt.
// v on the line at u is v0 + k * (u - u0).
export function seamLine(a, bands, which) {
	const t = which === 'head' ? bands.headStart : bands.gripEnd;
	const tilt = (which === 'head' ? bands.headTilt : bands.gripTilt) || 0;
	const bin = Math.max(0, Math.min(a.BINS - 1, Math.floor(t * a.BINS)));
	return { v0: a.vMin + t * a.L, u0: a.center[bin], k: Math.tan(tilt) };
}

// Which part a point of the weapon (u, v) belongs to, seams and all.
export function partOf(a, bands, u, v) {
	if (bands.headPath || bands.gripPath) {
		const m = partMask(a, bands);
		const i = Math.floor((u - m.u0) / m.cell), j = Math.floor((v - m.v0) / m.cell);
		// Outside the grid's solid cells (an edge pixel): the nearest solid one.
		for (let r = 0; r <= 3; r++) {
			for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
				const x = i + di, y = j + dj;
				if (x < 0 || y < 0 || x >= m.W || y >= m.H) continue;
				const c = m.cells[y * m.W + x];
				if (c) return c === 3 ? 'head' : c === 1 ? 'grip' : 'haft';
			}
		}
	}
	const h = seamLine(a, bands, 'head');
	if (v >= h.v0 + h.k * (u - h.u0)) return 'head';
	const g = seamLine(a, bands, 'grip');
	if (v <= g.v0 + g.k * (u - g.u0)) return 'grip';
	return 'haft';
}

export function partAt(t, bands) {
	if (t >= bands.headStart) return 'head';
	if (t <= bands.gripEnd) return 'grip';
	return 'haft';
}

// Solid area per bin, tagged by part, with its distance from the hand (m).
export function partProfile(a, pxPerM = PX_PER_M, custom = null) {
	const bands = partBands(a, pxPerM, custom);
	const binLen = a.L / a.BINS;
	const k = pxPerM * pxPerM;
	if (bands.headPath || bands.gripPath) {
		// Drawn seams: read the parts straight off the grid, row by row.
		const m = partMask(a, bands);
		const bins = [];
		const cellArea = (m.cell * m.cell) / k;
		for (let j = 0; j < m.H; j++) {
			const v = m.v0 + (j + 0.5) * m.cell;
			const n = [0, 0, 0, 0];
			for (let i = 0; i < m.W; i++) n[m.cells[j * m.W + i]]++;
			const t = Math.max(0, Math.min(1, (v - a.vMin) / a.L));
			for (const [c, part] of [[1, 'grip'], [2, 'haft'], [3, 'head']]) if (n[c]) bins.push({ t, part, v: v / pxPerM, area: n[c] * cellArea });
		}
		return { bands, bins };
	}
	if (!bands.headTilt && !bands.gripTilt) {
		const bins = a.fill.map((f, b) => {
			const t = (b + 0.5) / a.BINS;
			return { t, part: partAt(t, bands), v: (a.vMin + t * a.L) / pxPerM, area: (f * binLen) / k };
		});
		return { bands, bins };
	}
	// Tilted seams cut across a slice: split its solid runs where the seam
	// lines cross them, and give each piece to its own part.
	const h = seamLine(a, bands, 'head'), g = seamLine(a, bands, 'grip');
	const bins = [];
	for (let b = 0; b < a.BINS; b++) {
		const t = (b + 0.5) / a.BINS;
		const v = a.vMin + t * a.L;
		const cuts = [h, g].filter((l) => l.k).map((l) => l.u0 + (v - l.v0) / l.k);
		for (const [u0, u1] of scanRuns(a.local, v)) {
			const xs = [u0, ...cuts.filter((x) => x > u0 && x < u1).sort((p, q) => p - q), u1];
			for (let i = 0; i + 1 < xs.length; i++) {
				const w = xs[i + 1] - xs[i];
				if (w > 0) bins.push({ t, part: partOf(a, bands, (xs[i] + xs[i + 1]) / 2, v), v: v / pxPerM, area: (w * binLen) / k });
			}
		}
	}
	return { bands, bins };
}
export function physicalStats(a, type, material = 'iron', pxPerM = PX_PER_M) {
	const area = Math.abs(signedArea(a.pts)) / (pxPerM * pxPerM); // m²
	const thick = THICKNESS[type] ?? 0.02;
	const dens = (DENSITY[material] || 1) * 7800 * 0.3; // softened for game feel
	const mass = Math.max(0.4, Math.min(14, area * thick * dens));
	// Balance: centroid distance from the grip, in metres.
	const c = centroid(a.pts);
	const balance = dist(c, a.grip) / pxPerM;
	const reach = a.far / pxPerM; // grip to tip
	const inertia = mass * balance * balance + 0.05;
	const speed = Math.max(0.6, Math.min(4, 2.4 / Math.sqrt(inertia + 0.1)));
	return { mass, balance, reach, speed, area, inertia };
}

// 1–5 rating helpers for UI dots.
export const rate = (v, lo, hi) => Math.max(1, Math.min(5, Math.round(1 + ((v - lo) / (hi - lo)) * 4)));

// One call for the UI: outline + hand ring → everything the screens need.
// Returns { error } for strokes that can't become a weapon.
export function readWeapon(outline, ring, opts = {}) {
	if (!outline || outline.length < 8) return { error: 'short' };
	const b = bounds(outline);
	if (Math.max(b.w, b.h) < 60) return { error: 'small' };
	const grip = findGrip(outline, ring);
	if (!grip) return { error: 'grip' };
	const a = analyse(outline, grip, opts);
	if (a.crossings > 6) return { error: 'tangled', analysis: a };
	const ranked = guessType(a);
	return { grip, analysis: a, ranked, type: ranked[0].type };
}
