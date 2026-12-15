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
		// How close a drawing must be (lower is closer), the width/length band
		// its blade must fall in, and how clipped its point must be (an even
		// point or a square end is near 0). Tuned by
		// tests/onecraft-oddities.test.mjs: shaky copies score up to ~0.005,
		// a broad pointed sword 0.007 but with no clip, other weapons 0.02+.
		maxScore: 0.015,
		widthBand: [0.12, 0.24],
		clipBand: [0.35, 1.5],
	},
};

const N = 64;

function pathLength(p) {
	let d = 0;
	for (let i = 1; i < p.length; i++) d += Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y);
	return d;
}

// N points evenly along the closed outline.
function resample(pts) {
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
	return { pts: pts2, width: (maxX - minX) / size, length: (maxY - minY) / size, clip: clipOf(pts2) };
}

// The clipped point: at one end of the weapon, one edge runs straight to the
// tip while the other cuts in (0 = an even point or a square end, near 1 =
// clipped hard to one side). The biggest of the two ends.
function clipOf(pts) {
	let minY = Infinity, maxY = -Infinity;
	for (const q of pts) { minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
	const len = maxY - minY || 1;
	const across = (lo, hi) => {
		let a = Infinity, b = -Infinity;
		for (const q of pts) if (q.y >= minY + lo * len && q.y <= minY + hi * len) { a = Math.min(a, q.x); b = Math.max(b, q.x); }
		return [a, b];
	};
	let best = 0;
	for (const [end, mid] of [[[0, 0.04], [0.25, 0.4]], [[0.96, 1], [0.6, 0.75]]]) {
		const [L, R] = across(...mid), [a, b] = across(...end);
		if (!isFinite(L) || !isFinite(a) || R - L < 1e-6) continue;
		const dl = (a - L) / (R - L), dr = (R - b) / (R - L);
		best = Math.max(best, Math.abs(dl - dr));
	}
	return best;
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
	const ratio = me.width / (me.length || 1);
	const out = {};
	for (const [k, t] of Object.entries(prepared)) {
		out[k] = { score: Math.min(...variants(me.pts).map((v) => greedy(v, t.pts))), ratio, clip: me.clip };
	}
	return out;
}

// The oddity this outline draws, or null.
export function matchOddity(outline) {
	if (!outline || outline.length < 8) return null;
	const scores = oddityScores(outline);
	for (const [k, o] of Object.entries(ODDITIES)) {
		const s = scores[k];
		if (s.score <= o.maxScore && s.ratio >= o.widthBand[0] && s.ratio <= o.widthBand[1] && s.clip >= o.clipBand[0] && s.clip <= o.clipBand[1]) return k;
	}
	return null;
}
