// OneCraft oddities: named weapons that unlock when the player draws one
// closely enough. Each comes forged and empowered, with fixed stats.
//
// Matching is on the device, with the $P point-cloud recognizer (Vatavu,
// Anthony and Wobbrock, 2012): both outlines are resampled, centred and
// scaled, turned to their long axis, and compared both ways round and
// mirrored, so orientation and where the stroke starts don't matter. A
// second check compares the blade's width with its length.

// The Buster Sword's outline, traced from a reference image (sheet pixels,
// point up). Only these points are kept; not the image.
const BUSTER = [[172.6, 63.0], [178.6, 63.0], [198.5, 87.0], [213.5, 99.0], [216.5, 105.0], [237.5, 129.0], [233.9, 423.0], [239.9, 429.0], [239.6, 447.0], [202.3, 453.0], [201.7, 537.0], [190.7, 537.0], [193.4, 453.0], [157.6, 447.0], [157.4, 423.0], [162.9, 417.0], [172.6, 63.0]];

export const ODDITIES = {
	buster: {
		name: 'Buster Sword',
		outline: BUSTER.map(([x, y]) => ({ x, y })),
		// What it comes with: no forge or empower choices.
		weapon: {
			type: 'sword',
			colours: { head: 'darksteel', haft: 'darksteel', grip: 'iron' },
			trait: 'heavy', rarity: 'legendary', strength: 2,
			blessing: 'ironWill', blesser: null,
		},
		// Its own levels, above anything a mixed build reaches (4.5): a
		// legend's numbers. Speed stays modest; it is huge.
		// levels: { power: 5.5, durability: 5.5, block: 5, crit: 4.5, speed: 3.5, magic: 3 },
		// Relics may reach tier 6 (tierValue and the tables still support it); only pure builds stopped using it.
		levels: { power: 6, durability: 6, block: 5, crit: 4.5, speed: 3.5, magic: 3 },
		// Its signature move: every fifth swing is a huge overhead blow that
		// can't be parried or blocked.
		// Its finer model: two holes through the blade just above the guard
		// (fractions of the blade's length, radius as a share of its width),
		// and a bright bevel along the cutting edge.
		model: { holes: [0.07, 0.15], holeR: 0.17, bevel: 0.2 },
		// Its own scene: a picture behind it on its page (onecraft-fx/), and
		// light rays drawn live along the picture's beam (image space, 0 to 1
		// from the bottom-left: where the beam enters, where it lands, and
		// its width at each end).
		scene: { image: 'relic-buster.webp', aspect: 1122 / 1402, rays: { from: [0.25, 1.02], to: [0.62, 0.33], w0: 0.07, w1: 0.2 }, petals: ['#F4C542', '#FBF6EA'] },
		signature: { name: 'Braver', verb: 'BRAVER!', every: 5, mul: 1.6 },
		// How close a drawing must be (lower is closer), the width/length band
		// its blade must fall in, and how clipped its point must be (an even
		// point or a square end is near 0). Tuned by
		// tests/onecraft-oddities.test.mjs: hand-drawn-style copies score up to
		// ~0.012 with the tip 0.56+ to an edge; a broad pointed sword or a
		// cleaver has its tip near the middle; ordinary weapons aren't broad.
		maxScore: 0.025,
		widthBand: [0.1, 0.28],
		clipBand: [0.4, 1.5],
		minBroad: 0.5,
	},
};

const N = 64;

function pathLength(p) {
	let d = 0;
	for (let i = 1; i < p.length; i++) d += Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y);
	return d;
}

// N points evenly along the closed outline.
function resample(pts, N = 64) {
	const p = [...pts, pts[0]].map((q) => ({ x: q.x, y: q.y }));
	const step = pathLength(p) / (N - 1);
	const out = [{ ...p[0] }];
	let acc = 0;
	for (let i = 1; i < p.length; i++) {
		const a = p[i - 1], b = p[i];
		let d = Math.hypot(b.x - a.x, b.y - a.y);
		if (acc + d >= step && d > 0) {
			const t = (step - acc) / d;
			const q = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
			out.push(q);
			p.splice(i, 0, q);
			acc = 0;
		} else acc += d;
	}
	while (out.length < N) out.push({ ...out[out.length - 1] });
	return out.slice(0, N);
}

// Centre on the centroid, turn the long axis upright, scale to unit size.
function normalise(pts) {
	let cx = 0, cy = 0;
	for (const q of pts) { cx += q.x; cy += q.y; }
	cx /= pts.length; cy /= pts.length;
	let sxx = 0, syy = 0, sxy = 0;
	for (const q of pts) { const a = q.x - cx, b = q.y - cy; sxx += a * a; syy += b * b; sxy += a * b; }
	const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy) - Math.PI / 2;
	const c = Math.cos(-ang), s = Math.sin(-ang);
	const r = pts.map((q) => ({ x: (q.x - cx) * c - (q.y - cy) * s, y: (q.x - cx) * s + (q.y - cy) * c }));
	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
	for (const q of r) { minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
	const size = Math.max(maxX - minX, maxY - minY) || 1;
	const pts2 = r.map((q) => ({ x: q.x / size, y: q.y / size }));
	return { pts: pts2, width: (maxX - minX) / size, length: (maxY - minY) / size, clip: clipOf(pts2), broad: broadOf(pts2) };
}

// The clipped point: where the very tip sits across the blade. A Buster's
// tip is at one edge (one edge runs straight to it, the other cuts in), a
// pointed sword's is in the middle, and a square end averages to the
// middle. 0 = centred, about 1 = at an edge; the larger of the two ends.
function clipOf(pts) {
	let minY = Infinity, maxY = -Infinity;
	for (const q of pts) { minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
	const len = maxY - minY || 1;
	const across = (lo, hi) => {
		let a = Infinity, b = -Infinity;
		for (const q of pts) if (q.y >= minY + lo * len && q.y <= minY + hi * len) { a = Math.min(a, q.x); b = Math.max(b, q.x); }
		return [a, b];
	};
	const tipX = (lo, hi) => {
		let sum = 0, n = 0;
		for (const q of pts) if (q.y >= minY + lo * len && q.y <= minY + hi * len) { sum += q.x; n++; }
		return n ? sum / n : NaN;
	};
	let best = 0;
	for (const [end, mid] of [[[0, 0.02], [0.25, 0.4]], [[0.98, 1], [0.6, 0.75]]]) {
		const [L, R] = across(...mid), t = tipX(...end);
		if (!isFinite(L) || !isFinite(t) || R - L < 1e-6) continue;
		best = Math.max(best, Math.abs((t - (L + R) / 2) / ((R - L) / 2)));
	}
	return best;
}

// How much of the length is broad (at least 55% of the widest part, which is
// often a big guard): a long
// slab of blade, not a short head on a pole.
function broadOf(pts) {
	let minY = Infinity, maxY = -Infinity;
	for (const q of pts) { minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
	const bins = 20, w = new Array(bins).fill(0), lo = new Array(bins).fill(Infinity), hi = new Array(bins).fill(-Infinity);
	for (const q of pts) {
		const k = Math.min(bins - 1, Math.floor(((q.y - minY) / (maxY - minY || 1)) * bins));
		lo[k] = Math.min(lo[k], q.x); hi[k] = Math.max(hi[k], q.x);
	}
	for (let k = 0; k < bins; k++) w[k] = isFinite(lo[k]) ? hi[k] - lo[k] : 0;
	const top = Math.max(...w);
	return w.filter((v) => v >= top * 0.55).length / bins;
}

// $P greedy cloud distance, both match directions, a few start points.
function cloudDistance(a, b, start) {
	const n = a.length, used = new Array(n).fill(false);
	let sum = 0, i = start;
	do {
		let best = Infinity, idx = -1;
		for (let j = 0; j < n; j++) if (!used[j]) {
			const d = Math.hypot(a[i].x - b[j].x, a[i].y - b[j].y);
			if (d < best) { best = d; idx = j; }
		}
		used[idx] = true;
		const w = 1 - ((i - start + n) % n) / n;
		sum += w * best;
		i = (i + 1) % n;
	} while (i !== start);
	return sum;
}
function greedy(a, b) {
	const step = Math.floor(Math.sqrt(N));
	let min = Infinity;
	for (let s = 0; s < N; s += step) min = Math.min(min, cloudDistance(a, b, s), cloudDistance(b, a, s));
	return min / N;
}

const variants = (p) => [p, p.map((q) => ({ x: -q.x, y: -q.y })), p.map((q) => ({ x: -q.x, y: q.y })), p.map((q) => ({ x: q.x, y: -q.y }))];

const prepared = Object.fromEntries(Object.entries(ODDITIES).map(([k, o]) => [k, normalise(resample(o.outline))]));

// How close an outline is to each oddity: { key: { score, ratio } }.
export function oddityScores(outline) {
	const me = normalise(resample(outline));
	// The tip and broadness need more points than the match does.
	const dense = normalise(resample(outline, 240));
	me.clip = dense.clip;
	me.broad = dense.broad;
	const ratio = me.width / (me.length || 1);
	const out = {};
	for (const [k, t] of Object.entries(prepared)) {
		out[k] = { score: Math.min(...variants(me.pts).map((v) => greedy(v, t.pts))), ratio, clip: me.clip, broad: me.broad };
	}
	return out;
}

// The oddity this outline draws, or null.
export function matchOddity(outline) {
	if (!outline || outline.length < 8) return null;
	const scores = oddityScores(outline);
	for (const [k, o] of Object.entries(ODDITIES)) {
		const s = scores[k];
		if (s.score <= o.maxScore && s.ratio >= o.widthBand[0] && s.ratio <= o.widthBand[1] && s.clip >= o.clipBand[0] && s.clip <= o.clipBand[1] && s.broad >= o.minBroad) return k;
	}
	return null;
}
