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

// Where a bladed weapon cuts. side is the way its edge faces across the weapon
// (+1 is +u, -1 is -u, 0 when both sides are sharp), and edges are the sharp
// stretches of the outline, as {u, v} points: one, or two for a double edge.
// Null for weapons with no edge. For drawing only: stats never read it.
//   axe: the outer rim of the side its head sticks out.
//   scythe: the inside of the curve, from the haft to the point.
//   sword: the outside of a bend, else the side its point is on, else both.
//   spear: both sides of the point.
export function cuttingEdge(a, bands, type) {
	if (!TYPES[type]?.blade) return null;
	const pts = a.local, n = pts.length, at = (i) => pts[(i + n) % n];
	let area = 0;
	for (let i = 0; i < n; i++) area += at(i).u * at(i + 1).v - at(i + 1).u * at(i).v;
	const turn = Math.sign(area) || 1;
	// Which way the outline faces at each point (a unit vector out of the shape).
	const out = pts.map((_, i) => {
		const du = at(i + 2).u - at(i - 2).u, dv = at(i + 2).v - at(i - 2).v, l = Math.hypot(du, dv) || 1;
		return { u: (turn * dv) / l, v: (-turn * du) / l };
	});
	// The handle's own line, carried on up through the head.
	const binV = (b) => a.vMin + ((b + 0.5) / a.BINS) * a.L;
	const g = Math.max(0, Math.min(a.BINS - 1, Math.floor(a.gripT * a.BINS)));
	const top = a.headStartBin > g + 2 ? a.headStartBin - 1 : Math.min(a.BINS - 1, g + 2);
	const lean = Math.max(-0.4, Math.min(0.4, (a.center[top] - a.center[g]) / Math.max(1, binV(top) - binV(g))));
	const off = (q) => q.u - (a.center[g] + (q.v - binV(g)) * lean);
	const seam = a.vMin + bands.headStart * a.L;
	let head = pts.map((q) => partOf(a, bands, q.u, q.v) === 'head');
	// A sickle or a guardless sword is blade almost from the hand up: with no
	// widening to find, too little of it is "head".
	const bare = a.headStartBin < 0 && !bands.lassos && !bands.headPath && (type === 'scythe' || type === 'sword');
	if (bare) head = pts.map((q) => q.v > a.L * 0.12);
	if (head.filter(Boolean).length < 8) head = pts.map((q) => q.v > Math.min(seam, a.far * 0.6));
	const H = pts.filter((_, i) => head[i]);
	const right = Math.max(...H.map(off)), left = -Math.min(...H.map(off));
	const reach = Math.max(right, left), wide = right >= left ? 1 : -1;
	// The longest unbroken stretch of outline that passes a test (short gaps,
	// a nick or a wobble in the line, are bridged).
	const stretch = (test) => {
		const ok = pts.map((_, i) => head[i] && test(i));
		const start = ok.findIndex((o, i) => !o && !ok[(i + 1) % n] && !ok[(i + 2) % n] && !ok[(i + 3) % n]);
		if (start < 0) return null;
		let best = null, run = null, gap = 0;
		const len = (r) => { let l = 0; for (let i = r[0]; i < r[1]; i++) l += Math.hypot(at(i + 1).u - at(i).u, at(i + 1).v - at(i).v); return l; };
		const close = () => { if (run && (!best || len(run) > len(best))) best = run; run = null; };
		for (let k = 1; k <= n; k++) {
			const i = start + k;
			if (ok[i % n]) { if (run) run[1] = i; else run = [i, i]; gap = 0; } else if (run && ++gap > 3) close();
		}
		close();
		if (!best || len(best) < a.L * 0.04) return null;
		const path = [];
		for (let i = best[0]; i <= best[1]; i++) path.push({ u: at(i).u, v: at(i).v });
		return path[0].v <= path[path.length - 1].v ? path : path.reverse(); // hand end first
	};
	const facing = (side, k = 0.35) => (i) => out[i].u * side > k;
	const give = (side, ...edges) => { const e = edges.filter(Boolean); return e.length ? { side: e.length > 1 ? 0 : side, edges: e } : null; };

	if (type === 'axe') {
		const rim = (side, r) => stretch((i) => off(pts[i]) * side > r * 0.55 && facing(side)(i));
		// Two equal wings: a double axe.
		if (Math.min(right, left) > reach * 0.75) return give(wide, rim(1, right), rim(-1, left));
		return give(wide, rim(wide, reach));
	}
	if (type === 'scythe') {
		// Does the handle run on to the top (a scythe), or is it all one curve
		// (a sickle)? The free end of the blade differs: out to the side, or up.
		const topV = Math.max(...H.map((q) => q.v));
		let on = 0;
		for (let k = 0; k < 10; k++) {
			const v = seam + ((k + 0.5) / 10) * (topV * 0.85 - seam);
			if (pointInPolygon({ x: a.center[g] + (v - binV(g)) * lean, y: v }, pts.map((q) => ({ x: q.u, y: q.v })))) on++;
		}
		const pole = on >= 7 && a.headStartBin >= 0;
		const root = pole ? { u: a.center[g] + (topV - binV(g)) * lean, v: topV } : { u: a.center[top], v: binV(top) };
		const point = H.reduce((m, q) => ((pole ? off(q) * wide > off(m) * wide : Math.hypot(q.u - root.u, q.v - root.v) > Math.hypot(m.u - root.u, m.v - root.v)) ? q : m));
		const blade = H.filter((q) => !pole || off(q) * wide > a.shaftW);
		const mid = blade.reduce((m, q) => ({ u: m.u + q.u / blade.length, v: m.v + q.v / blade.length }), { u: 0, v: 0 });
		// From the blade toward the straight line between its ends: the inside.
		let iu = (root.u + point.u) / 2 - mid.u, iv = (root.v + point.v) / 2 - mid.v;
		if (pole) { iu = 0; iv = -1; } // it hangs: the inside is underneath
		const l = Math.hypot(iu, iv) || 1;
		const side = pole ? wide : Math.sign(iu) || 1;
		return give(side, stretch((i) => (!pole || off(pts[i]) * wide > a.shaftW) && (out[i].u * iu + out[i].v * iv) / l > 0.25));
	}
	if (type === 'spear') return give(0, stretch(facing(1, 0.2)), stretch(facing(-1, 0.2)));
	// Sword: how far the middle of the blade bows from the line between its ends.
	const b0 = Math.min(a.BINS - 4, bare ? g + 3 : Math.max(g + 1, Math.floor(bands.headStart * a.BINS)) + (a.guard ? 3 : 0)), b1 = Math.max(b0 + 2, Math.floor(b0 + (a.BINS - b0) * 0.8));
	let bow = 0;
	for (let b = b0; b <= b1; b++) {
		const d = a.center[b] - (a.center[b0] + ((a.center[b1] - a.center[b0]) * (b - b0)) / (b1 - b0));
		if (Math.abs(d) > Math.abs(bow)) bow = d;
	}
	const mid = Math.floor((b0 + b1) / 2), slant = a.tip ? H.reduce((m, q) => (q.v > m.v ? q : m)).u - (a.center[mid] + (a.center[mid] - a.center[b0])) : 0;
	const w = a.width[mid];
	// A blade that swells toward its tip (a falchion, a machete) cuts with its
	// belly: the side that swings out as it widens.
	const swell = a.width[b1] - a.width[b0], belly = a.center[b1] - a.center[b0];
	const side = swell > a.width[b0] * 0.4 && Math.abs(belly) > swell * 0.25 ? Math.sign(belly) : Math.abs(bow) > Math.max(a.L * 0.012, w * 0.12) ? Math.sign(bow) : Math.abs(slant) > w * 0.28 ? Math.sign(slant) : 0;
	return side ? give(side, stretch(facing(side))) : give(0, stretch(facing(1)), stretch(facing(-1)));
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
	const base = { gripEnd: Math.min(gripEnd, headStart), headStart, gripTilt: 0, headTilt: 0 };
	// Lassos without the old numbers: the numbers are read off the lassos.
	if (custom?.lassos) return withLassos(a, custom.lassos, pxPerM);
	return base;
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
	// Lassos (the parts as the player circled them) ride along as they are.
	if (b.lassos) out.lassos = cleanLassos(b.lassos);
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
	const key = JSON.stringify([bands.gripEnd, bands.headStart, bands.gripTilt, bands.headTilt, bands.headPath, bands.gripPath, bands.lassos]);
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
	// Lassos: every solid cell takes the part whose loops hold its centre.
	if (bands.lassos) {
		const polys = lassoPolys(a, bands.lassos);
		for (let j = 0; j < H; j++) {
			const v = v0 + (j + 0.5) * cell;
			for (let i = 0; i < W; i++) if (cells[j * W + i]) cells[j * W + i] = lassoCode(polys, u0 + (i + 0.5) * cell, v);
		}
		const mask = { W, H, u0, v0, cell, cells };
		per.set(key, mask);
		return mask;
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
	if (bands.lassos) return PART_OF_CODE[lassoCode(lassoPolys(a, bands.lassos), u, v)];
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

export function partAt(t, bands, a = null) {
	// Lassos have no length bands: ask what most of the weapon at that
	// slice belongs to (needs the analysis).
	if (bands.lassos && a) {
		const v = a.vMin + t * a.L;
		const w = { grip: 0, haft: 0, head: 0 };
		for (const [r0, r1] of scanRuns(a.local, v)) {
			const n = 8;
			for (let i = 0; i < n; i++) w[partOf(a, bands, r0 + ((i + 0.5) / n) * (r1 - r0), v)] += (r1 - r0) / n;
		}
		return w.grip >= w.head && w.grip >= w.haft && w.grip > 0 ? 'grip' : w.head >= w.haft && w.head > 0 ? 'head' : 'haft';
	}
	if (t >= bands.headStart) return 'head';
	if (t <= bands.gripEnd) return 'grip';
	return 'haft';
}

// Solid area per bin, tagged by part, with its distance from the hand (m).
export function partProfile(a, pxPerM = PX_PER_M, custom = null) {
	const bands = partBands(a, pxPerM, custom);
	const binLen = a.L / a.BINS;
	const k = pxPerM * pxPerM;
	if (bands.headPath || bands.gripPath || bands.lassos) {
		// Drawn seams and lassos: read the parts straight off the grid, row by row.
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
// ---------------------------------------------------------- lassos ---
// A weapon's parts as the player circled them. A lasso is a closed loop in
// sheet coordinates (open loops close themselves). Each marked part is a
// list of loops: lassos = { head: [loop, ...], grip: [loop, ...] }, a loop
// being [[x, y], ...] in whole pixels. Anything of the weapon inside a
// part's loops belongs to it; priority grip > head > haft (haft is
// everything left). Old saved seams convert with bandsToLassos.

export const LASSO_PARTS = ['head', 'grip'];
export const MAX_LOOPS = 12;
export const MAX_LOOP_PTS = 48;
const PART_OF_CODE = [null, 'grip', 'haft', 'head'];

// What a part is called for a weapon type. A bow's string is its head (the
// part that does the hurting), its body the haft (block, durability).
// Keys stay head / haft / grip everywhere; this is only for words.
export const PART_NAMES = { bow: { head: 'string', haft: 'body', grip: 'grip' } };
export const partName = (type, part) => PART_NAMES[type]?.[part] ?? part;

// Sheet point <-> the weapon's own frame (u across, v along, from the hand).
export function sheetToLocal(a, [x, y]) {
	const dx = x - a.grip.x, dy = y - a.grip.y;
	return [dx * -a.axis.y + dy * a.axis.x, dx * a.axis.x + dy * a.axis.y];
}
export function localToSheet(a, u, v) {
	return [a.grip.x + v * a.axis.x - u * a.axis.y, a.grip.y + v * a.axis.y + u * a.axis.x];
}

// A drawn stroke ([{x, y}] or [[x, y]]) as one tidy loop: closed by joining
// its end to its start, thinned and rounded to whole pixels. null if it
// encloses (almost) nothing.
export function lassoLoop(stroke) {
	let pts = (stroke || []).map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.x, y: p.y })).filter((p) => isFinite(p.x) && isFinite(p.y));
	if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-6) pts = pts.slice(0, -1);
	if (pts.length < 3 || Math.abs(signedArea(pts)) < 120) return null;
	if (pts.length > MAX_LOOP_PTS) pts = resample(pts, MAX_LOOP_PTS, true);
	return pts.map((p) => [Math.round(p.x), Math.round(p.y)]);
}

// Lassos as they are kept: whole-number loops only, a sane count of them.
export function cleanLassos(l) {
	const out = { head: [], grip: [] };
	for (const part of LASSO_PARTS) {
		for (const loop of (l && l[part]) || []) {
			if (!Array.isArray(loop) || loop.length < 3) continue;
			let pts = loop.filter((p) => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1])).map(([x, y]) => [Math.round(x), Math.round(y)]);
			if (pts.length < 3) continue;
			if (pts.length > MAX_LOOP_PTS * 2) { const step = pts.length / (MAX_LOOP_PTS * 2); pts = Array.from({ length: MAX_LOOP_PTS * 2 }, (_, i) => pts[Math.floor(i * step)]); }
			out[part].push(pts);
			if (out[part].length >= MAX_LOOPS * 12) break;
		}
	}
	// auto: the part still holds only the game's own guess (a pre-fill, not
	// the player's marking). The player's first loop replaces it.
	out.auto = { head: !!(l?.auto?.head && out.head.length), grip: !!(l?.auto?.grip && out.grip.length) };
	return out;
}

// The loops in the weapon's frame, each with its bounding box, remembered
// per analysis.
const lassoCache = new WeakMap();
const lassoByObject = new WeakMap();
function lassoPolys(a, lassos) {
	// Asked thousands of times with the same object: remember it by identity
	// first, and by content (JSON) when a fresh copy turns up.
	let byObj = lassoByObject.get(a);
	if (!byObj) lassoByObject.set(a, (byObj = new WeakMap()));
	const hit = byObj.get(lassos);
	if (hit) return hit;
	const key = JSON.stringify(lassos);
	let per = lassoCache.get(a);
	if (!per) lassoCache.set(a, (per = new Map()));
	if (per.has(key)) { byObj.set(lassos, per.get(key)); return per.get(key); }
	const polys = {};
	for (const part of LASSO_PARTS) {
		polys[part] = (lassos[part] || []).map((loop) => {
			const p = loop.map((q) => sheetToLocal(a, q));
			let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
			for (const [u, v] of p) { x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
			return { p, x0, x1, y0, y1 };
		});
	}
	per.set(key, polys);
	byObj.set(lassos, polys);
	return polys;
}
function insideLoop(poly, u, v) {
	if (u < poly.x0 || u > poly.x1 || v < poly.y0 || v > poly.y1) return false;
	let inside = false;
	const p = poly.p;
	for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
		if (p[i][1] > v !== p[j][1] > v && u < ((p[j][0] - p[i][0]) * (v - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) inside = !inside;
	}
	return inside;
}
// 1 grip, 2 haft, 3 head (the part grid's codes).
function lassoCode(polys, u, v) {
	if (polys.grip.some((q) => insideLoop(q, u, v))) return 1;
	if (polys.head.some((q) => insideLoop(q, u, v))) return 3;
	return 2;
}

// Which loops of a part hold a sheet point? (Tapping a lit region.)
export function loopsAt(a, lassos, part, x, y) {
	const [u, v] = sheetToLocal(a, [x, y]);
	const polys = lassoPolys(a, lassos);
	return polys[part].map((q, i) => (insideLoop(q, u, v) ? i : -1)).filter((i) => i >= 0);
}

// Does a loop (sheet coordinates) hold any of the weapon? Samples the
// solid rows; a loop in empty air, or a sliver, holds nothing.
export function loopHitsWeapon(a, loop) {
	const poly = lassoPolys(a, { head: [loop], grip: [] }).head[0];
	if (!poly) return false;
	const rows = 48;
	for (let i = 0; i < rows; i++) {
		const v = a.vMin + ((i + 0.5) / rows) * a.L;
		if (v < poly.y0 || v > poly.y1) continue;
		for (const [r0, r1] of scanRuns(a.local, v)) {
			for (let k = 0; k < 5; k++) if (insideLoop(poly, r0 + ((k + 0.5) / 5) * (r1 - r0), v)) return true;
		}
	}
	return false;
}

// A box (corners in the weapon's frame) as a loop in sheet coordinates.
const boxLoop = (a, corners) => corners.map(([u, v]) => localToSheet(a, u, v).map(Math.round));
const frameSpan = (a) => {
	let uMin = Infinity, uMax = -Infinity;
	for (const q of a.local) { uMin = Math.min(uMin, q.u); uMax = Math.max(uMax, q.u); }
	return [uMin, uMax];
};

// A bow's string: the thin run of the outline that is nearly straight from
// end to end, beside a thicker limb. Scans the weapon row by row, takes
// the thinnest run wherever there are two or more, and keeps it only when
// those runs line up straight over most of the length. null if unsure.
export function findBowString(a) {
	const rows = 90;
	let samples = [];
	for (let i = 0; i < rows; i++) {
		const v = a.vMin + ((i + 0.5) / rows) * a.L;
		const runs = scanRuns(a.local, v);
		if (runs.length < 2) continue;
		let thin = runs[0], fat = 0;
		for (const r of runs) { fat = Math.max(fat, r[1] - r[0]); if (r[1] - r[0] < thin[1] - thin[0]) thin = r; }
		const w = thin[1] - thin[0];
		if (w > fat * 0.6 || w > a.L * 0.1) continue;
		samples.push({ v, c: (thin[0] + thin[1]) / 2, w });
	}
	const fit = (s) => {
		const n = s.length;
		const mv = s.reduce((t, q) => t + q.v, 0) / n, mc = s.reduce((t, q) => t + q.c, 0) / n;
		let svv = 0, svc = 0;
		for (const q of s) { svv += (q.v - mv) ** 2; svc += (q.v - mv) * (q.c - mc); }
		const c1 = svv > 0 ? svc / svv : 0;
		return { c0: mc - c1 * mv, c1 };
	};
	for (let pass = 0; pass < 2 && samples.length >= 8; pass++) {
		const f = fit(samples);
		const res = samples.map((q) => Math.abs(q.c - (f.c0 + f.c1 * q.v)));
		const rms = Math.sqrt(res.reduce((t, r) => t + r * r, 0) / res.length);
		const keep = samples.filter((q, i) => res[i] <= Math.max(2.5 * rms, 3));
		if (keep.length === samples.length) break;
		samples = keep;
	}
	if (samples.length < rows * 0.3) return null;
	const f = fit(samples);
	const rms = Math.sqrt(samples.reduce((t, q) => t + (q.c - (f.c0 + f.c1 * q.v)) ** 2, 0) / samples.length);
	const vA = samples[0].v, vB = samples[samples.length - 1].v;
	if (rms > a.L * 0.015 || vB - vA < a.L * 0.4) return null;
	const ws = samples.map((q) => q.w).sort((p, q) => p - q);
	return { ...f, vA, vB, hw: ws[ws.length >> 1] / 2 + 5 };
}

// What the game guesses before the player corrects it. Grip: a box round
// the hand (the whole slice, or for a bow just the limb it holds). Head:
// the old automatic head band, or for a bow its string (no guess if it
// can't be sure; the player is asked to circle it).
export function defaultLassos(a, pxPerM = PX_PER_M, type = null) {
	if (type === 'bow') {
		const pad = 30, hand = 0.11 * pxPerM, vBot = a.vMin - pad;
		// Just the limb the hand is on: the runs at the hand and a bit up.
		let u0 = Infinity, u1 = -Infinity;
		for (const v of [0, 0.06 * pxPerM, hand]) {
			let best = null, bd = Infinity;
			for (const r of scanRuns(a.local, v)) {
				const d = r[0] <= 0 && r[1] >= 0 ? 0 : Math.min(Math.abs(r[0]), Math.abs(r[1]));
				if (d < bd) { bd = d; best = r; }
			}
			if (best) { u0 = Math.min(u0, best[0]); u1 = Math.max(u1, best[1]); }
		}
		if (!isFinite(u0)) { u0 = -14; u1 = 14; }
		const out = { head: [], grip: [boxLoop(a, [[u0 - 6, vBot], [u1 + 6, vBot], [u1 + 6, hand], [u0 - 6, hand]])] };
		const s = findBowString(a);
		if (s) {
			const at = (v) => s.c0 + s.c1 * v;
			out.head.push(boxLoop(a, [[at(s.vA) - s.hw, s.vA], [at(s.vA) + s.hw, s.vA], [at(s.vB) + s.hw, s.vB], [at(s.vB) - s.hw, s.vB]]));
		}
		out.auto = { head: out.head.length > 0, grip: out.grip.length > 0 };
		return out;
	}
	const guess = bandsToLassos(a, partBands(a, pxPerM), pxPerM);
	guess.auto = { head: guess.head.length > 0, grip: guess.grip.length > 0 };
	return guess;
}

// Old seams become lassos: a straight (maybe leaning) seam is a box over
// everything beyond it; a seam drawn freehand is the part it made, as a
// stack of row boxes read off the old part grid. Same parts, same look.
export function bandsToLassos(a, bands, pxPerM = PX_PER_M) {
	const legacy = { ...bands };
	delete legacy.lassos;
	const b = partBands(a, pxPerM, legacy);
	const [uMin, uMax] = frameSpan(a);
	const uL = uMin - 40, uR = uMax + 40, vTop = a.vMin + a.L + 60, vBot = a.vMin - 60;
	const out = { head: [], grip: [] };
	const mask = b.headPath || b.gripPath ? partMask(a, b) : null;
	for (const part of LASSO_PARTS) {
		if (mask && b[`${part}Path`]) {
			out[part] = maskLoops(a, mask, part === 'head' ? 3 : 1);
			continue;
		}
		const l = seamLine(a, b, part);
		const y = (u) => l.v0 + l.k * (u - l.u0);
		const edge = part === 'head' ? vTop : vBot;
		out[part].push(boxLoop(a, [[uL, y(uL)], [uR, y(uR)], [uR, edge], [uL, edge]]));
	}
	return out;
}

// Cells of one part in the part grid as boxes: runs per row, three rows to
// a box, the edges overlapping a hair so no gap opens between boxes.
function maskLoops(a, m, code) {
	const loops = [];
	const group = 3;
	for (let j0 = 0; j0 < m.H; j0 += group) {
		const j = Math.min(m.H - 1, j0 + (group >> 1));
		const runs = [];
		for (let i = 0; i < m.W; i++) {
			if (m.cells[j * m.W + i] !== code) continue;
			if (runs.length && runs[runs.length - 1][1] === i) runs[runs.length - 1][1] = i + 1;
			else runs.push([i, i + 1]);
		}
		const vLo = m.v0 + j0 * m.cell - 0.5, vHi = m.v0 + Math.min(m.H, j0 + group) * m.cell + 0.5;
		for (const [i0, i1] of runs) loops.push(boxLoop(a, [[m.u0 + i0 * m.cell - 0.5, vLo], [m.u0 + i1 * m.cell + 0.5, vLo], [m.u0 + i1 * m.cell + 0.5, vHi], [m.u0 + i0 * m.cell - 0.5, vHi]]));
	}
	return loops;
}

// Where the lassos put the head's start and the grip's end along the
// weapon (0 pommel to 1 tip): the old band numbers, kept meaningful for
// anything that still thinks in length (the 3D head swell, the heat map).
export function lassoNumbers(a, lassos) {
	const m = partMask(a, { lassos });
	const n = { 1: new Array(m.H).fill(0), 3: new Array(m.H).fill(0) };
	const tot = { 1: 0, 3: 0 };
	for (let j = 0; j < m.H; j++) for (let i = 0; i < m.W; i++) { const c = m.cells[j * m.W + i]; if (c === 1 || c === 3) { n[c][j]++; tot[c]++; } }
	const tAt = (j) => Math.max(0, Math.min(1, (m.v0 + (j + 0.5) * m.cell - a.vMin) / a.L));
	const pct = (code, frac) => {
		let acc = 0;
		for (let j = 0; j < m.H; j++) { acc += n[code][j]; if (acc >= tot[code] * frac) return tAt(j); }
		return 1;
	};
	return {
		gripEnd: tot[1] ? pct(1, 0.97) : Math.max(0, -a.vMin / a.L),
		headStart: tot[3] ? pct(3, 0.03) : 1,
	};
}

// Bands that carry these lassos (the numbers are read off them). A part
// with no loops stays empty: only what the player circled is that part
// (the game's guesses are just a pre-fill, see defaultLassos).
export function withLassos(a, lassos, pxPerM = PX_PER_M, type = null) {
	const l = cleanLassos(lassos);
	const n = lassoNumbers(a, l);
	return clampBands(a, { gripEnd: n.gripEnd, headStart: n.headStart, gripTilt: 0, headTilt: 0, lassos: l });
}

// Bands that have lassos: old saved seams are converted (their numbers and
// tilts kept), new weapons get the game's guesses to correct.
export function upgradeBands(a, bands, pxPerM = PX_PER_M, type = null) {
	if (bands?.lassos) return bands;
	if (bands && isFinite(bands.gripEnd) && isFinite(bands.headStart)) {
		const b = clampBands(a, bands);
		b.lassos = cleanLassos(bandsToLassos(a, b, pxPerM));
		return b;
	}
	return withLassos(a, defaultLassos(a, pxPerM, type), pxPerM, type);
}

// One call: outline + hand + lassos in, a way to ask "which part is this
// point?" out (sheet coordinates). lassos null = the game's own guesses;
// a part left out has no loops (an empty grip stays empty).
export function partsFromLassos(outline, grip, lassos = null, opts = {}) {
	const a = analyse(outline, grip, { mirror: !!opts.mirror });
	const pxPerM = opts.pxPerM || PX_PER_M;
	const bands = withLassos(a, lassos || defaultLassos(a, pxPerM, opts.type), pxPerM, opts.type);
	const at = (x, y) => { const [u, v] = sheetToLocal(a, [x, y]); return partOf(a, bands, u, v); };
	return {
		analysis: a, bands, lassos: bands.lassos,
		at,
		// The word for the part there: a bow's head is its string.
		nameAt: (x, y) => partName(opts.type, at(x, y)),
		profile: () => partProfile(a, pxPerM, bands),
	};
}


// ------------------------------------------------- per-part thickness ---
// How thick each part is forged, metres. Everything but a bow is one
// thickness for its type. A bow's string is a thin cord, its body the
// type's usual, its grip a little fuller than the body.
export const PART_THICKNESS = { bow: { head: 0.003, haft: 0.012, grip: 0.017 } };
export const partThickness = (type, part) => PART_THICKNESS[type]?.[part] ?? THICKNESS[type] ?? 0.02;
// The string is drawn this wide (metres) and this deep however wide the
// player circled it.
export const BOW_STRING_WIDTH = 0.002;
export const BOW_STRING_DEPTH = 0.002;
// How much to scale a part's depth against the body's: the body is 1, the
// grip its thickness ratio, the string a fixed cord depth whatever the
// body's depth (bodyDepth, metres) is.
export function partDepthMul(type, part, bodyDepth = 0.02) {
	if (type !== 'bow') return 1;
	if (part === 'head') return Math.min(1, BOW_STRING_DEPTH / (bodyDepth || BOW_STRING_DEPTH));
	return partThickness(type, part) / partThickness(type, 'haft');
}

// The run of one part along a row of the weapon (u across) nearest a
// point: its centre and width in sheet pixels, or null. Used to pull a
// bow's string in to a thin cord along its own centre line.
export function partRunAt(a, bands, part, u, v) {
	const m = partMask(a, bands);
	const code = { grip: 1, haft: 2, head: 3 }[part];
	const j0 = Math.floor((v - m.v0) / m.cell);
	for (const dj of [0, 1, -1, 2, -2]) {
		const j = j0 + dj;
		if (j < 0 || j >= m.H) continue;
		let best = null, bd = Infinity, i = 0;
		while (i < m.W) {
			if (m.cells[j * m.W + i] !== code) { i++; continue; }
			let e = i;
			while (e < m.W && m.cells[j * m.W + e] === code) e++;
			const x0 = m.u0 + i * m.cell, x1 = m.u0 + e * m.cell;
			const d = u >= x0 && u <= x1 ? 0 : Math.min(Math.abs(u - x0), Math.abs(u - x1));
			if (d < bd) { bd = d; best = { c: (x0 + x1) / 2, w: x1 - x0 }; }
			i = e;
		}
		if (best) return best;
	}
	return null;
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
