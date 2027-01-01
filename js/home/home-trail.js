/* The ever-connecting trail: one piece per section, joined at the edges by shared x "ports". */
(function () {
	'use strict';

	const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
	const ramp = (v, a, b) => clamp((v - a) / (b - a), 0, 1);
	const NS = 'http://www.w3.org/2000/svg';
	const TIP = 0.68;
	// the contour at the very end keeps the nature half's green; its digits are navy (home-bridge.js)
	const LAND = '#1E7A4C';
	// no line grows or shrinks faster than this, px a second
	const SPEED = 1400;
	// length of one drawn piece: whole dashes (7 on, 6 off), so they run on across the joins
	const BIT = 390;

	// ---------- Shapes ----------

	// corners rounded (or cut round) with radius r
	function fillet(pts, r) {
		const out = [pts[0]];
		for (let i = 1; i < pts.length - 1; i++) {
			const a = pts[i - 1];
			const b = pts[i];
			const c = pts[i + 1];
			const p = Math.min(r, Math.hypot(b[0] - a[0], b[1] - a[1]) / 2) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
			const q = Math.min(r, Math.hypot(c[0] - b[0], c[1] - b[1]) / 2) / (Math.hypot(c[0] - b[0], c[1] - b[1]) || 1);
			const s = [b[0] + (a[0] - b[0]) * p, b[1] + (a[1] - b[1]) * p];
			const e = [b[0] + (c[0] - b[0]) * q, b[1] + (c[1] - b[1]) * q];
			for (let k = 0; k <= 6; k++) {
				const t = k / 6;
				const u = 1 - t;
				out.push([u * u * s[0] + 2 * u * t * b[0] + t * t * e[0], u * u * s[1] + 2 * u * t * b[1] + t * t * e[1]]);
			}
		}
		out.push(pts[pts.length - 1]);
		return out;
	}

	function resample(pts, step) {
		const out = [pts[0]];
		for (let i = 1; i < pts.length; i++) {
			const [x0, y0] = pts[i - 1];
			const [x1, y1] = pts[i];
			const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
			for (let k = 1; k <= n; k++) out.push([x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n]);
		}
		return out;
	}

	// hand-plotted: small bends that die out at both ends, so pieces meet straight
	function wind(corners, amp, radius) {
		const pts = resample(fillet(corners, radius || 18), 6);
		let run = 0;
		const at = pts.map((p, i) => (run += i ? Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0));
		return pts.map((p, i) => {
			const a = pts[Math.max(0, i - 1)];
			const b = pts[Math.min(pts.length - 1, i + 1)];
			const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
			const ease = Math.min(1, at[i] / 40, (run - at[i]) / 40);
			const d = amp * ease * (0.7 * Math.sin(at[i] / 37) + 0.3 * Math.sin(at[i] / 13 + 1));
			return [p[0] - (b[1] - a[1]) / l * d, p[1] + (b[0] - a[0]) / l * d];
		});
	}

	const circuit = corners => fillet(corners, 7);

	// straight and 45 degrees only: down, across, down
	function elbow(a, b, across) {
		const dx = b[0] - a[0];
		const c = Math.min(Math.abs(dx) / 2, 18, Math.abs(across - a[1]), Math.abs(b[1] - across));
		const s = Math.sign(dx) || 1;
		if (Math.abs(dx) < 2) return [a, b];
		return [a, [a[0], across - c], [a[0] + s * c, across], [b[0] - s * c, across], [b[0], across + c], b];
	}

	// ---------- One piece of trail ----------

	// s[i] is the height the reader's tip must reach before point i is drawn
	function measure(pts, h) {
		const at = [0];
		const s = [pts[0][1]];
		for (let i = 1; i < pts.length; i++) {
			const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
			at.push(at[i - 1] + d);
			s.push(Math.max(pts[i][1], s[i - 1] + d * 0.25));
		}
		const len = at[at.length - 1];
		if (h) for (let i = 0; i < s.length; i++) s[i] = Math.min(s[i], h - (len - at[i]) * 0.04);
		return { pts, at, s, len };
	}
	function line(pts, o) {
		o = o || {};
		return Object.assign(measure(pts, o.h), { marks: [] }, o);
	}
	// how far along the first point below height y is
	function firstBelow(l, y) {
		for (let i = 0; i < l.pts.length; i++) if (l.pts[i][1] > y) return i ? l.at[i - 1] + (l.at[i] - l.at[i - 1]) * clamp((y - l.pts[i - 1][1]) / (l.pts[i][1] - l.pts[i - 1][1] || 1), 0, 1) : 0;
		return l.len;
	}

	function lengthAt(l, y) {
		const n = l.s.length - 1;
		if (y >= l.s[n]) return l.len;
		if (y <= l.s[0]) return 0;
		let a = 0;
		let b = n;
		while (b - a > 1) {
			const m = (a + b) >> 1;
			if (l.s[m] <= y) a = m;
			else b = m;
		}
		return l.at[a] + (l.at[b] - l.at[a]) * (y - l.s[a]) / (l.s[b] - l.s[a] || 1);
	}

	// the first point further along than d
	function after(l, d) {
		let a = 0;
		let b = l.at.length;
		while (a < b) {
			const m = (a + b) >> 1;
			if (l.at[m] > d) b = m;
			else a = m + 1;
		}
		return a;
	}

	function pointAt(l, d) {
		const i = clamp(after(l, d), 1, l.at.length - 1);
		const t = clamp((d - l.at[i - 1]) / (l.at[i] - l.at[i - 1] || 1), 0, 1);
		return [l.pts[i - 1][0] + (l.pts[i][0] - l.pts[i - 1][0]) * t, l.pts[i - 1][1] + (l.pts[i][1] - l.pts[i - 1][1]) * t];
	}

	// path data between two lengths
	function data(l, from, to) {
		if (to - from < 0.5) return '';
		const f = p => p[0].toFixed(1) + ' ' + p[1].toFixed(1);
		let d = 'M' + f(pointAt(l, from));
		for (let i = after(l, from); i < l.pts.length && l.at[i] < to; i++) d += 'L' + f(l.pts[i]);
		return d + 'L' + f(pointAt(l, to));
	}

	// points along a cubic, without its first
	function bez(a, b, c, d, n) {
		const out = [];
		for (let k = 1; k <= (n || 24); k++) {
			const t = k / (n || 24);
			const u = 1 - t;
			const at = i => u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t * t * t * d[i];
			out.push([at(0), at(1)]);
		}
		return out;
	}

	// n points evenly spaced along a polyline
	function even(pts, n) {
		const l = line(pts);
		return Array.from({ length: n }, (_, i) => pointAt(l, l.len * i / (n - 1)));
	}

	// how far along, from `from`, a tip at height y has drawn; level runs are not jumped
	function reach(l, from, y, H) {
		let s = null;
		let last = from;
		for (let i = 0; i < l.pts.length; i++) {
			if (l.at[i] < from) continue;
			const was = s;
			s = Math.max(l.pts[i][1], was === null ? l.pts[i][1] : was + (l.at[i] - l.at[i - 1]) * 0.25);
			s = Math.max(was === null ? s : was, Math.min(s, H - (l.len - l.at[i]) * 0.04));
			if (s >= y) return was === null ? from : last + (l.at[i] - last) * clamp((y - was) / (s - was || 1), 0, 1);
			last = l.at[i];
		}
		return l.len;
	}

	// how far along the last point above height y is: anything after it is out of sight
	function lastAbove(l, y) {
		const n = l.pts.length - 1;
		for (let i = n; i >= 0; i--) {
			if (l.pts[i][1] >= y) continue;
			if (i === n) return l.len;
			// part of the way along the run that leaves the window
			return l.at[i] + (l.at[i + 1] - l.at[i]) * clamp((y - l.pts[i][1]) / (l.pts[i + 1][1] - l.pts[i][1] || 1), 0, 1);
		}
		return 0;
	}

	const api = { fillet, wind, elbow, line, measure, lengthAt, data, bez, even, reach, firstBelow };
	if (typeof document === 'undefined') {
		globalThis.TrailGeo = api;
		return;
	}
	globalThis.TrailGeo = api;

	// ---------- The page ----------

	const $ = s => document.querySelector(s);
	const root = document.documentElement;
	const still = matchMedia('(prefers-reduced-motion: reduce)');
	const moving = () => root.classList.contains('is-scrub') && !still.matches;

	// a box in the coordinates of `host`
	function rel(node, host) {
		const r = node.getBoundingClientRect();
		const h = host.getBoundingClientRect();
		const x = r.left - h.left;
		const y = r.top - h.top;
		return { x, y, w: r.width, h: r.height, r: x + r.width, b: y + r.height };
	}
	// the inked lines of an element's text, not its box
	function textRects(node, host) {
		const h = host.getBoundingClientRect();
		const range = document.createRange();
		range.selectNodeContents(node);
		return [...range.getClientRects()].filter(r => r.width > 1).map(r => ({ x: r.left - h.left, y: r.top - h.top, w: r.width, h: r.height, r: r.right - h.left, b: r.bottom - h.top }));
	}
	function lastWord(node, host) {
		const text = node.firstChild;
		const match = text && text.textContent.match(/\S+\s*$/);
		if (!match) return null;
		const range = document.createRange();
		range.setStart(text, match.index);
		range.setEnd(text, match.index + match[0].trimEnd().length);
		const r = range.getBoundingClientRect();
		const h = host.getBoundingClientRect();
		return { x: r.left - h.left, y: r.top - h.top, w: r.width, h: r.height, r: r.right - h.left, b: r.bottom - h.top };
	}

	function svgEl(name, attrs, parent) {
		const node = document.createElementNS(NS, name);
		for (const k in attrs) node.setAttribute(k, attrs[k]);
		if (parent) parent.appendChild(node);
		return node;
	}

	// the shared numbers: every join reads its x from here
	function ports() {
		const W = root.clientWidth;
		const narrow = W < 700;
		const edge = sel => {
			const node = $(sel);
			return node ? node.getBoundingClientRect().left : 0;
		};
		const gutter = edge('.hike .wrap');
		const left = narrow ? 9 : Math.max(12, Math.round(gutter - 28));
		const right = W - left;
		const head = $('#education');
		// the widest line of the heading block decides how far left it reaches
		const ink = head ? [head, $('.chalk-head .lead')].filter(Boolean).flatMap(n => textRects(n, document.body)) : [];
		const article = edge('.logbook .wrap');
		const editor = $('.code-stage .editor');
		const upright = matchMedia('(max-width: 820px), (orientation: portrait)').matches;
		let words = Infinity;
		for (const node of document.querySelectorAll('.pacey h2, .pacey .pm-head p, .pacey .pm-card, .pacey .pm-margin, .pacey .pm-cap')) {
			const r = node.getBoundingClientRect();
			if (r.width > 1) words = Math.min(words, r.left);
		}
		return {
			W, narrow, upright, left, right,
			// bottom of the opening, by the caption
			open: 0,
			jungle: left,
			edu: narrow ? 6 : Math.round(clamp((ink.length ? Math.min(...ink.map(r => r.x)) : W * 0.33) - 40, left, W / 2)),
			code: upright ? W - 4 : !editor || !moving() ? right : Math.round(W * 0.58 - 14),
			pacey: narrow ? 9 : Math.round(clamp(Math.min(left, words - 22), 12, W / 2)),
			log: narrow ? 9 : Math.max(left, Math.round(article - 40))
		};
	}

	// ---------- Sections ----------

	// each returns { host, z, lines, tip?(rect, vh), neutral? } or null where it cannot be placed
	const builders = {
		opening(P) {
			const section = $('.opening');
			const host = $('.opening .stage');
			const words = textRects($('.summit figcaption .data'), host)[0];
			if (!words) return null;
			const H = host.offsetHeight;
			const ring = [words.r + 16, words.y + words.h / 2];
			P.open = Math.round(Math.min(ring[0] + 22, P.W - 12));
			const l = line(wind([ring, [P.open, ring[1] + 16], [P.open, H]], 0, 14), { cls: 't-dash' });
			l.marks.push({ type: 'dot', p: ring, d: 0, r: 4.5 });
			l.want = env => {
				const r = section.getBoundingClientRect();
				// the mountain's own scroll is the last 3.4 screens of the opening
				return l.len * ramp(1 - (r.bottom - H) / (3.4 * H), 0.9, 0.98);
			};
			return { host, z: 3, lines: [l] };
		},

		hike(P) {
			const host = $('.hike');
			const H = host.offsetHeight;
			const profile = $('.profile');
			const title = $('.climb h2');
			const across = Math.min(30, parseFloat(getComputedStyle(host).paddingTop) / 2);
			const head = wind([[P.open, 0], [P.open, across], [P.left, across + 12], [P.left, across + 60]], 0, 14);
			const chart = () => {
				const node = profile && profile.querySelector('svg:not(.trail) .line');
				const d = node && node.getAttribute('d');
				return d ? d.slice(1).split('L').map(p => p.split(' ').map(Number)) : [];
			};
			let points = chart();
			if (points.length < 2) {
				const l = line(head.concat(wind([[P.left, across + 60], [P.left, H - 60], [P.right, H - 24], [P.right, H]], 3, 14)), { cls: 't-dash', h: H });
				return { host, z: -1, lines: [l] };
			}
			const amp = P.narrow ? 2 : 6;
			const home = rel(profile, host);
			// the heading sticks, so the chart's resting place is worked out from the block it is in
			const space = [parseFloat(getComputedStyle(title).marginBottom) || 0, parseFloat(getComputedStyle(profile).marginTop) || 0];
			const y0 = rel($('.climb'), host).y + title.offsetHeight + (space[1] < 0 ? space[0] + space[1] : Math.max(...space));
			// where the chart is held just now, in the section's own coordinates
			const at = () => {
				const p = profile.getBoundingClientRect();
				const h = host.getBoundingClientRect();
				return moving() ? [p.left - h.left, p.top - h.top] : [home.x, y0];
			};
			const down = line(head, { cls: 't-dash' });
			const climb = line(points, { cls: 't-climb' });
			// never behind its dot
			climb.speed = () => 1e6;
			const out = line([[P.right, H - 1], [P.right, H]], { cls: 't-dash' });
			const route = (l, key, make) => {
				if (l.key === key) return;
				l.key = key;
				Object.assign(l, measure(make(), H));
				l.shown = '';
			};
			down.live = () => {
				const [x, y] = at();
				const first = points[0];
				route(down, x.toFixed(0) + ':' + y.toFixed(0), () => {
					const end = y + first[1];
					const way = head.concat(wind([[P.left, across + 60], [P.left, end - 14]], amp).slice(1));
					return way.concat(bez([P.left, end - 14], [P.left, end - 5], [P.left + 5, end], [P.left + 14, end], 8), [[x + first[0], end]]);
				});
			};
			down.want = env => (env.tip >= at()[1] + points[0][1] ? down.len : lengthAt(down, env.tip));
			// the travelled part of the chart line, up to its dot; all of it once the peak is passed
			climb.live = () => {
				const now = chart();
				if (now.length > 1 && String(now) !== String(points)) {
					points = now;
					down.key = out.key = '';
				}
				route(climb, String(points), () => points);
			};
			const after = env => {
				const set = host.afterPeak;
				const leaving = ramp(env.vh * 1.32 - host.getBoundingClientRect().bottom, 0, env.vh * 0.32);
				return Math.max(Number.isFinite(set) ? clamp(set, 0, 1) : 0, leaving);
			};
			climb.want = env => {
				const dot = profile.querySelector('svg:not(.trail) .dot');
				if (env.full || after(env) > 0 || !dot) return climb.len;
				const x = +dot.getAttribute('cx');
				let i = 1;
				while (i < points.length - 1 && points[i][0] < x) i++;
				const t = clamp((x - points[i - 1][0]) / (points[i][0] - points[i - 1][0] || 1), 0, 1);
				return climb.at[i - 1] + (climb.at[i] - climb.at[i - 1]) * t;
			};
			out.live = () => {
				const [x, y] = at();
				const last = points[points.length - 1];
				route(out, x.toFixed(0) + ':' + y.toFixed(0), () => {
					const from = [x + last[0], y + last[1]];
					return [from, [P.right - 10, from[1]]].concat(bez([P.right - 10, from[1]], [P.right - 4, from[1]], [P.right, from[1] + 4], [P.right, from[1] + 10], 8), wind([[P.right, from[1] + 10], [P.right, Math.max(H, from[1] + 11)]], amp).slice(1));
				});
			};
			// grows from the dot with the scroll after the peak, and is there when the section ends
			out.want = env => out.len * after(env);
			down.live();
			out.live();
			return [
				{ host, z: -1, lines: [down] },
				{ host: profile, z: 1, lines: [climb] },
				{ host, z: -1, lines: [out] }
			];
		},

		// in, strike "Conquer.", bring "Connect.", out: one unbroken line
		connect(P) {
			const section = $('.connect');
			const word = $('.conquer');
			const next = $('.connect-word');
			const caption = $('.connect-caption');
			const wide = matchMedia('(min-width: 64rem)').matches;
			const pinned = moving() && section.classList.contains('is-pinned');
			const host = pinned ? $(wide ? '.connect-stage' : '.connect-words') : section;
			const track = pinned && !wide ? $('.connect-run') : section;
			const H = host.offsetHeight;
			const w = rel(word, host);
			const c = rel(next, host);
			const cap = rel(caption, host);
			const fig = rel($('.sign'), host);
			const amp = P.narrow ? 1.5 : 4;
			const T = w.h * 0.09;
			const V = [[1.01, 0.34], [0.06, 0.74], [0.97, 0.45], [0.1, 0.82], [1.01, 0.57], [-0.01, 0.86]]
				.map(([x, y]) => [w.x + w.w * x, w.y + w.h * y]);

			// in: down the right of the word, into the first stroke, which runs right to left
			const top = pinned && wide ? Math.min(w.y, fig.y) : w.y;
			const across = Math.max(20, top - 36);
			const down = Math.max(across + 20, V[0][1] - 30);
			// wide screens have the photo on the right, so the line passes over it first
			const side = wide ? Math.min(P.right, w.x + w.w + 48) : P.right;
			let pts = wind(side < P.right - 2 ? [[P.right, 0], [P.right, across], [side, across], [side, down]] : [[side, 0], [side, down]], amp, 24);
			pts = pts.concat(bez([side, down], [side, down + 20], [V[0][0] + clamp(side - V[0][0], 0, 16), V[0][1]], V[0]));
			const i1 = pts.length - 1;
			for (let i = 0; i < V.length - 1; i++) {
				const out = i ? [V[i][0], V[i][1] + T] : [V[0][0] - w.w * 0.18, V[0][1]];
				pts = pts.concat(bez(V[i], out, [V[i + 1][0], V[i + 1][1] - T * (i === V.length - 2 ? 2.5 : 1)], V[i + 1]));
			}
			const i2 = pts.length - 1;

			// round into the next row and under the new word
			const end = V[V.length - 1];
			const U0 = [c.x + 8, c.y + c.h * 0.94];
			const U1 = [c.r + 6, U0[1] - 2];
			// out to the left of the new word's first letter, then under it
			const lx = Math.max(4, c.x - (P.narrow ? 11 : 26));
			const my = c.y + c.h * 0.45;
			const k = (my - end[1]) / 2;
			pts = pts.concat(bez(end, [end[0], end[1] + k], [lx, my - k], [lx, my], 24));
			pts = pts.concat(bez([lx, my], [lx, my + (U0[1] - my) * 0.6], [lx + (U0[0] - lx) * 0.3, U0[1]], U0, 20));
			const i3 = pts.length - 1;
			pts = pts.concat(bez(U0, [U0[0] + c.w / 3, U0[1]], [U1[0] - c.w / 3, U1[1]], U1, 40));
			const i4 = pts.length - 1;
			let i5 = i4;

			// out: beside the caption, then to the bottom port; on phones the pen turns round at the
			// end of the word and comes back under it, to leave on the left
			const bx = P.narrow ? P.jungle : Math.min(P.right, Math.max(cap.r, c.r) + 36);
			if (P.narrow) {
				const B0 = [U1[0] - 6, U1[1] + 9];
				const B1 = [c.x + 12, U0[1] + 12];
				pts = pts.concat(bez(U1, [U1[0] + 12, U1[1]], [U1[0] + 10, B0[1]], B0, 12));
				pts = pts.concat(bez(B0, [B0[0] - c.w / 3, B0[1] - 1], [B1[0] + c.w / 3, B1[1] - 3], B1, 40));
				i5 = pts.length - 1;
				pts = pts.concat(bez(B1, [bx + 4, B1[1] + 1], [bx, B1[1] + 10], [bx, U1[1] + 48]));
			} else {
				const turn = Math.min(40, bx - U1[0]);
				pts = pts.concat(bez(U1, [U1[0] + turn, U1[1]], [bx, U1[1] + 12], [bx, U1[1] + 48]));
			}
			const gap = bx - P.jungle;
			if (Math.abs(gap) < 2) {
				pts = pts.concat(wind([[bx, U1[1] + 48], [bx, H]], amp).slice(1));
			} else {
				const y = Math.max(U1[1] + 60, Math.min(cap.b + 16, H - 68));
				const r = Math.min(40, Math.abs(gap) / 2) * Math.sign(gap);
				pts = pts.concat(wind([[bx, U1[1] + 48], [bx, y]], amp).slice(1));
				pts = pts.concat(bez([bx, y], [bx, y + 18], [bx - r / 2, y + 30], [bx - r, y + 30]));
				pts = pts.concat(wind([[bx - r, y + 30], [P.jungle + r, y + 30]], amp).slice(1));
				pts = pts.concat(bez([P.jungle + r, y + 30], [P.jungle + r / 2, y + 30], [P.jungle, y + 42], [P.jungle, y + 60]));
				pts = pts.concat(wind([[P.jungle, y + 60], [P.jungle, H]], amp).slice(1));
			}
			const l = line(pts, { h: pinned ? 0 : H });
			const [d1, d2, d3, d4, d5] = [i1, i2, i3, i4, i5].map(i => l.at[i]);
			// the trail turns into pen strokes and back again over 30px
			const piece = base => ([a, b, width]) => ({ a: base + a, b: base + b, w: width });
			l.parts = [{ a: 0, b: d1 - 30, w: 2, dash: true },
				...[[0, 6, 2.4], [10, 17, 3], [20, 26, 3.7], [28, 30, 4.3]].map(piece(d1 - 30)),
				{ a: d1, b: d5, w: P.narrow ? 2.75 : 4.5 },
				...[[0, 2, 4.3], [4, 10, 3.7], [13, 20, 3], [23, 30, 2.4]].map(piece(d5)),
				{ a: d5 + 36, b: l.len, w: 2, dash: true }];

			const letters = [...next.children].map(node => ({ node, mid: rel(node, host).x + node.offsetWidth / 2 }));
			// the words follow the line
			const show = (D, said) => {
				word.style.opacity = D === null ? '' : (1 - 0.55 * ramp(D, d1, d2)).toFixed(2);
				const x = D !== null && D > d3 && D < d4 ? pointAt(l, D)[0] : -Infinity;
				for (const letter of letters) letter.node.style.opacity = D === null || D >= d4 || x >= letter.mid ? '' : 0;
				caption.style.opacity = D === null ? '' : said.toFixed(2);
			};
			const seg = { host, z: 2, lines: [l], reset: () => show(null) };
			section.classList.add('has-trail');
			if (pinned) {
				// a scribble is a fast pen: much more line than scroll, so it may not lag behind the reader
				l.speed = D => (D < d1 ? 3600 : D < d5 ? 9000 : SPEED);
				let said = 0;
				const REST = 0.72;
				l.want = env => {
					const r = track.getBoundingClientRect();
					const span = Math.max(1, r.height - H);
					// on wide screens the line is done early, and everything rests before the camphike
					const p = -r.top / span / (wide ? REST : 1);
					said = ramp(p, 0.66, 0.76);
					// it crosses the whole width, so that is spread over all of the way in
					const inAt = top => d1 * ramp(env.vh * TIP - top, 0, env.vh * TIP + 0.1 * span);
					const outAt = Math.max(d5, reach(l, d5, env.vh * TIP, H));
					if (p <= 0) return inAt(r.top);
					if (-r.top >= span) return Math.max(outAt, reach(l, d5, env.vh * TIP - r.top - span, H));
					const steps = [[0, inAt(0)], [0.1, d1], [0.36, d2], [0.48, d3], [0.66, d5], [0.76, d5], [0.96, outAt]];
					let k = 0;
					while (k < steps.length - 2 && p > steps[k + 1][0]) k++;
					const [a, b] = [steps[k], steps[k + 1]];
					return a[1] + (b[1] - a[1]) * ramp(p, a[0], b[0]);
				};
				l.after = (D, env) => show(env.full ? null : D, D >= d5 - 1 ? said : 0);
			}
			if (!pinned || wide) return seg;
			const rest = rel(track, section).b;
			const S = section.offsetHeight;
			return S - rest > 4 ? [seg, { host: section, z: -1, lines: [line(wind([[P.jungle, rest], [P.jungle, S]], amp), { cls: 't-dash' })] }] : seg;
		},

		jungle(P) {
			const host = $('.trek-head');
			const tick = $('.trek-ticks li');
			if (!tick) return null;
			const t = rel(tick, host);
			const amp = P.narrow ? 2 : 5;
			if (!t.w) {
				// static page: no ticks, the route on the map is the trail
				const all = $('.jungle');
				return { host: all, z: -1, lines: [line(wind([[P.jungle, 0], [P.jungle, all.offsetHeight]], amp), { cls: 't-dash' })] };
			}
			// on a phone it crosses halfway between the lede and the day, touching neither
			const across = (rel($('.trek-head .lede:last-of-type'), host).b + rel($('.trek-count'), host).y) / 2;
			const pts = P.narrow
				? [[P.jungle, 0], [P.jungle, across - 11], [P.jungle + 10, across], [t.x + 2, across], [t.x + 12, across + 11], [t.x + 12, t.y + 1.5]]
				: [[P.jungle, 0], [P.jungle, t.y - 20], [P.jungle + 8, t.y + 1.5], [t.x + 10, t.y + 1.5]];
			return { host, z: -1, lines: [line(wind(pts, P.narrow ? 0 : amp, 12), { cls: 't-dash' })], rectOf: $('.trek') };
		},

		bridge(P) {
			const section = $('.bridge');
			const host = $('.bridge-stage');
			const H = host.offsetHeight;
			if (!moving()) {
				const word = lastWord($('.bridge-b'), host);
				if (!word) return null;
				// static: the sentence is a block of its own, so the trace runs down its side
				const l = line(circuit(elbow([P.edu, word.b + 12], [P.edu, H], H - 30)), {});
				return { host, z: 1, lines: [l] };
			}
			const word = lastWord($('.bridge-b'), host);
			if (!word) return null;
			const x = clamp(word.r - Math.min(40, word.w / 2), 12, P.W - 12);
			const y = word.b + 8;
			const across = Math.min(H - 24, y + Math.max(22, (H - y) * 0.4));
			const l = line(circuit(elbow([x, y], [P.edu, H], across)), { h: H });
			l.marks.push({ type: 'dot', p: [x, y], d: 0, r: 4, cls: 't-pad' });
			const lines = [l];
			l.want = env => {
				const r = section.getBoundingClientRect();
				return lengthAt(l, env.tip) * ramp(-r.top / Math.max(1, r.height - H), 0.84, 0.97);
			};
			return { host, z: 1, lines };
		},

		// one line: to the bulb; then after the spark, as the sentence's underline and on down the right
		education(P) {
			const section = $('.education');
			const stage = $('.chalk-stage');
			const track = $('.chalk-track');
			if (!section || !stage) return null;
			const pinned = section.classList.contains('is-chalk') && moving();
			// the heading is above the stage only when it was moved out to make room
			const headOut = pinned && section.classList.contains('head-out');
			const W = stage.offsetWidth;
			const H = stage.offsetHeight;
			// the still page insets the stage, so the page's lanes are measured from the stage's own edge
			const off = pinned ? 0 : Math.round(stage.getBoundingClientRect().left);
			const page = W + off * 2;
			const side = (P.narrow ? page - 6 : page - Math.max(12, Math.round(P.left * 0.7))) - off;
			const lead = stage.querySelector('.chalk-head .lead');
			const leadB = !headOut && lead ? rel(lead, stage).b : 0;
			const bx = parseFloat(stage.style.getPropertyValue('--bulb-x'));
			const by = parseFloat(stage.style.getPropertyValue('--bulb-y'));
			let lane = null;
			if (pinned && Number.isFinite(bx) && Number.isFinite(by)) {
				const x = P.narrow ? 10 : 16;
				lane = stage.chalkLane && stage.chalkLane.length > 1 ? stage.chalkLane.slice() : [[x, by + 30], [bx, by + 30], [bx, by]];
			}
			// the sentence: its two ends and the height of its underline
			let say = stage.chalkSay;
			if (!say) {
				const parts = [...stage.querySelectorAll('.say-a, .say-b')].map(n => rel(n, stage));
				if (parts.length) {
					const low = parts[parts.length - 1];
					say = { x: Math.min(...parts.filter(r => r.b > low.y + 4).map(r => r.x)), r: low.r, y: low.b + 1 };
				} else say = { x: W * 0.3, r: W * 0.7, y: H * 0.3 };
			}
			const gx = lane ? lane[0][0] : (P.narrow ? P.edu : 16) - off;
			// it only steps sideways once it is past the heading and the lead
			const step = Math.min(say.y - 44, leadB && leadB < H ? leadB + 30 : 40);
			const fork = Math.max(step + 20, Math.min(say.y, lane ? lane[0][1] : say.y) - 30);
			const prefix = circuit(elbow([P.edu - off, 0], [gx, fork], step));
			const joint = measure(prefix).len;
			const toSay = circuit([[gx, fork], [gx, say.y], [say.x, say.y]]);
			const link = stage.querySelector('.chalk-foot a');
			const low = link ? Math.min(H - 5, Math.max(H - 28, rel(link, stage).b + 6)) : H - 28;
			const corner = 14;
			const onward = [[say.r, say.y], [side - corner, say.y]].concat(bez([side - corner, say.y], [side - 6, say.y], [side, say.y + 6], [side, say.y + corner], 8), circuit(elbow([side, say.y + corner], [P.code - off, H], low)).slice(1));
			const written = line(prefix.concat(toSay.slice(1), onward), { h: H });
			const base = measure(prefix.concat(toSay.slice(1))).len;
			const under = say.r - say.x;
			const seg = { host: stage, z: 0, lines: [written], rectOf: pinned ? stage : null };
			const num = (name, fallback) => {
				const v = parseFloat(stage.style.getPropertyValue(name));
				return Number.isFinite(v) ? v : fallback;
			};
			seg.bulb = () => stage.style.getPropertyValue('--bulb-x') + stage.style.getPropertyValue('--bulb-y') + String(stage.chalkLane || '') + (stage.chalkSay ? [stage.chalkSay.x, stage.chalkSay.r, stage.chalkSay.y].map(Math.round) : '');
			const scrolled = () => {
				const t = track.getBoundingClientRect();
				// the section's own unit: three stage heights
				return -t.top / Math.max(1, 3 * H);
			};
			const wrote = () => (pinned ? num('--written', ramp(scrolled(), 0.35, 0.52)) : 1);
			// once written, the rest grows with the scroll
			const rest = env => {
				if (env.full) return written.len;
				const top = stage.getBoundingClientRect().top;
				const here = Math.max(base + under, lengthAt(written, env.vh * TIP));
				if (!pinned) return lengthAt(written, env.tip);
				const held = base + under + (here - base - under) * ramp(scrolled(), 0.525, 0.79);
				return top < 0 ? Math.max(held, lengthAt(written, env.tip)) : held;
			};
			const afterSpark = env => {
				const w = wrote();
				return w >= 1 ? rest(env) : base + under * clamp(w, 0, 1);
			};
			written.want = afterSpark;
			if (lane) {
				const tail = [[gx, fork]].concat(circuit([[gx, fork], lane[0]].concat(lane.slice(1))).slice(1));
				const cable = line(prefix.concat(tail.slice(1)), { h: H });
				const from = even(tail, 90);
				const to = even(toSay, 90);
				const dot = { type: 'dot', p: [bx, by], d: cable.len, r: 4, cls: 't-pad' };
				written.marks.push(dot);
				let spark = null;
				let seen = 0;
				written.speed = () => (seen === 0 ? 3000 : SPEED);
				written.live = env => {
					const goal = clamp(num('--spark', num('--bulb-rubbed', 0)), 0, 1);
					const dt = env.dt;
					// coming back, the sentence is unwritten before the wire leaves it
					const leaving = seen === 2 && goal < 1 && written.cur > base + 1;
					spark = env.jump || spark === null ? goal : leaving ? 1 : spark + clamp(goal - spark, -dt * 2.5, dt * 2.5);
					if (spark !== goal) env.again();
					const mode = spark >= 1 ? 2 : spark > 0 ? 1 : 0;
					const key = mode === 1 ? 'm' + spark.toFixed(3) : String(mode);
					dot.off = mode !== 0;
					if (written.key === key) return;
					const full = written.key !== undefined && written.cur >= written.len - 1;
					written.key = key;
					let pts = prefix.concat(toSay.slice(1), onward);
					if (mode === 0) pts = cable.pts;
					else if (mode === 1) {
						const e = spark * spark * (3 - 2 * spark);
						const last = from.length - 1;
						const sx = num('--spark-x', from[last][0] + (say.x - from[last][0]) * e);
						const sy = num('--spark-y', from[last][1] + (say.y - from[last][1]) * e);
						// the far end rides the spark, while the two agree
						const riding = Math.max(0, 1 - Math.abs(goal - spark) * 8);
						const ex = (sx - (from[last][0] + (to[last][0] - from[last][0]) * e)) * riding;
						const ey = (sy - (from[last][1] + (to[last][1] - from[last][1]) * e)) * riding;
						pts = prefix.concat(from.map((p, i) => {
							const w = Math.pow(i / last, 4);
							return [p[0] + (to[i][0] - p[0]) * e + ex * w, p[1] + (to[i][1] - p[1]) * e + ey * w];
						}).slice(1));
					}
					Object.assign(written, measure(pts, H));
					written.shown = '';
					// a finished wire stays finished while it changes shape
					if (full && mode < 2 && seen < 2) written.cur = written.len;
					if (mode === 2 && seen < 2) written.cur = Math.min(written.cur, base);
					if (mode < 2 && seen === 2) written.cur = written.len;
					seen = mode;
					dot.d = cable.len;
				};
				written.want = env => {
					if (env.full) return written.len;
					if (seen === 2) return spark >= 1 ? afterSpark(env) : base;
					if (seen === 1) return written.len;
					return Math.max(lengthAt(written, env.tip), written.len * ramp(env.tip, 0, env.vh * (TIP - 0.4)));
				};
			}
			// what the section holds above and below the board
			const t = rel(track, section);
			const S = section.offsetHeight;
			const outer = (a, b) => ({ host: section, z: -1, lines: [line(a, { h: S })] });
			const segs = [seg];
			if (t.y > 2) segs.unshift(outer(circuit(elbow([P.edu, 0], [P.edu, t.y], t.y / 2))));
			if (S - t.b > 2) segs.push(outer(circuit([[P.code, t.b], [P.code, S]])));
			return segs;
		},

		coding(P) {
			const host = $('.code-stage');
			if (!host) return null;
			const H = host.offsetHeight;
			const editor = moving() ? $('.code-stage .editor') : $('.code-stage .run-strip');
			if (!editor) return null;
			const e = rel(editor, host);
			// the underline of the line being typed
			const caret = () => {
				const set = parseFloat(host.style.getPropertyValue('--caret-y'));
				if (Number.isFinite(set)) return set;
				const node = host.querySelector('.caret');
				const r = node && node.getBoundingClientRect();
				return r && r.height ? r.bottom - host.getBoundingClientRect().top : e.y + e.h / 2;
			};
			const route = y => {
				if (!moving()) return circuit([[P.code, 0], [P.code, y - 12], [P.code - 12, y], [Math.min(P.code - 12, e.r), y]]);
				// the builder draws on from the editor's left edge to the cursor
				if (P.upright) {
					// no room beside it: cross just above the editor and come down its left side
					const over = e.y - 6;
					return fillet([[P.code, 0], [P.code, over], [3, over], [3, y], [e.x, y]], 5);
				}
				const c = Math.max(2, Math.min(12, e.x - P.code));
				return circuit([[P.code, 0], [P.code, y - c], [P.code + c, y], [e.x, y]]);
			};
			const clampY = y => clamp(y, e.y + 12, e.b - 6);
			let y = clampY(moving() ? caret() : e.y + e.h / 2);
			const l = line(route(y), { h: H });
			if (moving()) {
				// it has reached the cursor by the time the page is pinned, however low the editor sits
				l.speed = () => 2400;
				l.want = env => Math.max(lengthAt(l, env.tip), l.len * ramp(env.tip, 0, env.vh * (TIP - 0.05)));
				l.live = env => {
					const goal = clampY(caret());
					if (Math.abs(goal - y) < 0.5) return;
					const full = l.cur >= l.len - 1;
					// it eases its own values; this only stops a sudden leap
					y = env.jump ? goal : y + clamp(goal - y, -SPEED * env.dt, SPEED * env.dt);
					if (y !== goal) env.again();
					Object.assign(l, measure(route(y), H));
					if (full) l.cur = l.len;
					l.shown = '';
				};
			}
			return { host, z: 0, lines: [l] };
		},

		// from the curl of the hand-drawn underline, down the left gutter
		pacey(P) {
			const section = $('.pacey');
			const heading = section && section.querySelector('h2');
			if (!heading) return null;
			const H = section.offsetHeight;
			const amp = P.narrow ? 1 : 3;
			const gx = P.pacey;
			const curl = () => {
				const box = heading.getBoundingClientRect();
				const home = section.getBoundingClientRect();
				const scale = heading.offsetWidth ? box.width / heading.offsetWidth : 1;
				const at = section.pmTrail || { x: (gx - (box.left - home.left)) / scale, y: heading.offsetHeight - 6.4 };
				return [box.left - home.left + at.x * scale, box.top - home.top + at.y * scale];
			};
			// straight down from the curl; it eases across only if the gutter here is another
			const route = ([x, y]) => {
				const end = Math.max(H, y + 1);
				if (Math.abs(x - gx) < 2) return wind([[x, y], [x, end]], amp);
				const drop = Math.max(40, Math.min(90, Math.abs(x - gx) * 1.4));
				return [[x, y]].concat(bez([x, y], [x, y + drop * 0.5], [gx, y + drop * 0.5], [gx, y + drop]), wind([[gx, y + drop], [gx, Math.max(end, y + drop + 1)]], amp).slice(1));
			};
			const l = line(route(curl()), { cls: 't-pencil' });
			l.parts = [];
			const slice = () => {
				// the underline's heavier pencil thins into the trail
				for (const [i, [a, b]] of [[0, 10], [10, 20], [20, 30], [30, l.len]].entries()) Object.assign(l.parts[i], { a, b });
			};
			l.parts = [2.6, 2.4, 2.2, 2].map(w => ({ w, a: 0, b: 0 }));
			slice();
			l.live = () => {
				const from = curl();
				const key = Math.round(from[0]) + ':' + Math.round(from[1]);
				if (key === l.key) return;
				l.key = key;
				const full = l.cur >= l.len - 1;
				Object.assign(l, measure(route(from), H));
				if (full) l.cur = l.len;
				slice();
				l.shown = '';
			};
			l.want = env => {
				if (env.full) return l.len;
				const drawn = section.classList.contains('pm-inked') || (!section.pmTrail && ((heading.querySelector('.pm-underline path') || { style: {} }).style.visibility !== 'hidden'));
				if (!drawn) return 0;
				// it lengthens with the reader's way through the three cards, from the heading to low on the screen
				const top = section.getBoundingClientRect().top;
				const from = curl()[1] + top + 24;
				const way = ramp(-top, env.vh * 0.4, H - env.vh);
				return lengthAt(l, from + (env.vh * 0.88 - from) * way - top);
			};
			return { host: section, z: 7, lines: [l] };
		},

		logbook(P) {
			const host = $('.logbook');
			const H = host.offsetHeight;
			const pad = parseFloat(getComputedStyle(host).paddingTop);
			const l = line(wind([[P.pacey, 0], [P.pacey, 10], [P.log, Math.min(pad - 10, 10 + Math.abs(P.log - P.pacey))], [P.log, H]], 0, 14), { h: H });
			for (const time of host.querySelectorAll('.rows time')) {
				const t = rel(time, host);
				const y = t.y + t.h / 2;
				const i = l.pts.findIndex(p => p[1] >= y);
				if (i > 0) l.marks.push({ type: 'dot', p: [P.log, y], d: l.at[i], r: 4 });
			}
			return { host, z: -1, neutral: true, blend: true, lines: [l] };
		},

		closing(P) {
			const host = $('.closing');
			const words = $('.closing-words');
			const rows = textRects(words, host);
			if (!rows.length) return null;
			const first = rows[0];
			const left = Math.min(...rows.map(r => r.x));
			const ty = first.y + first.h / 2;
			const band = $('.closing-band');
			const run = band.contourRun;
			const b = rel(band, host);
			const all = (run || []).map(p => [p[0] + b.x, p[1] + b.y]);
			const meets = x => Math.max(1, all.findIndex(p => p[0] >= x + 16));
			let tx = P.narrow ? P.log : Math.max(P.log, left - 40);
			// left of any loop of the contour that hangs over the point where they meet
			const blocked = x => all.some(p => Math.abs(p[0] - x) < 24 && p[1] < all[meets(x)][1] - 30);
			while (!P.narrow && tx > P.log && blocked(tx)) tx = Math.max(P.log, tx - 4);
			const turn = Math.max(12, ty - 46 - Math.abs(tx - P.log));
			const path = tx - P.log > 30
				? [[P.log, 0], [P.log, turn], [P.log + 22, turn + 22], [tx - 22, turn + 22], [tx, turn + 44], [tx, ty + 7]]
				: [[P.log, 0], [P.log, turn], [tx, ty - 22], [tx, ty + 7]];
			const l = line(wind(path, 0, 14), {});
			l.marks.push({ type: 'summit', p: [tx, ty], d: l.len - 10 });
			// above the band, whose own ground would hide it
			const seg = { host, z: 1, neutral: true, lines: [l] };
			if (!run) return seg;
			// the trail goes on past the words and runs into the contour, which then draws both ways
			const join = meets(tx);
			const [jx, jy] = all[join];
			const before = all[join - 1];
			const slope = Math.atan2(jy - before[1], jx - before[0]);
			const more = line([[tx, ty + 7], [tx, jy - 40]].concat(bez([tx, jy - 40], [tx, jy - 18], [jx - 16 * Math.cos(slope), jy - 16 * Math.sin(slope)], [jx, jy]).slice(1)), {});
			const contour = line(all.slice(join), { stroke: LAND });
			const back = line(all.slice(0, join + 1).reverse(), { stroke: LAND });
			// how far right it has been by each point: it doubles back, and the light lines must not
			let most = 0;
			const far = contour.pts.map(p => (most = Math.max(most, p[0])));
			const reach = d => Math.max(pointAt(contour, d)[0], far[clamp(after(contour, d) - 1, 0, far.length - 1)]);
			const pale = $('.closing-lines');
			const shown = () => {
				const r = band.getBoundingClientRect();
				return ramp(window.innerHeight - r.top, r.height * 0.6, r.height + 110);
			};
			// the page may end before the trail's usual height, so the map coming in moves it on too
			more.want = env => {
				if (env.full) return more.len;
				const r = band.getBoundingClientRect();
				return Math.max(lengthAt(more, env.tip), more.len * ramp(window.innerHeight - r.top, 0, r.height * 0.6));
			};
			contour.want = env => (env.full ? contour.len : contour.len * ramp(shown(), 0, 0.5));
			back.want = env => (env.full ? back.len : back.len * ramp(shown(), 0, 0.3));
			contour.speed = () => 2400;
			let open = 0;
			contour.after = (D, env) => {
				if (pale) pale.style.clipPath = env.full || D >= contour.len - 1 ? '' : 'inset(0 ' + Math.max(0, b.w - reach(D)).toFixed(1) + 'px 0 ' + (D > 0 ? Math.max(0, jx * (1 - ramp(shown(), 0, 0.3))) : jx).toFixed(1) + 'px)';
				// the digits carry on from its tip
				const goal = env.full ? 1 : D >= contour.len - 1 ? ramp(shown(), 0.5, 1) : 0;
				open = env.jump ? goal : open + clamp(goal - open, -1.6 * env.dt, 1.6 * env.dt);
				if (open !== goal) env.again();
				band.style.clipPath = open >= 1 ? '' : 'inset(0 ' + (50 * (1 - open)).toFixed(2) + '% 0 0)';
				band.style.visibility = open > 0 ? '' : 'hidden';
			};
			seg.reset = () => { band.style.clipPath = band.style.visibility = ''; if (pale) pale.style.clipPath = ''; };
			// on phones the trail comes down the edge of the screen, so it simply turns into the contour
			seg.lines.push(more, ...(P.narrow ? [] : [back]), contour);
			return seg;
		}
	};

	// ---------- Drawing ----------

	let segments = [];
	let chain = [];
	let frame = 0;
	let last = 0;
	let built = '';
	// how much of each line was showing, kept across rebuilds
	const drawn = new Map();

	function clear() {
		for (const l of chain) drawn.set(l.id, l.cur);
		for (const seg of segments) {
			seg.svg.remove();
			if (seg.reset) seg.reset();
		}
		segments = [];
		chain = [];
	}

	function mount(seg) {
		const host = seg.host;
		if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
		if (seg.z < 0) host.style.isolation = 'isolate';
		const svg = svgEl('svg', { class: 'trail' + (seg.neutral ? ' is-neutral' : ''), 'aria-hidden': 'true', focusable: 'false', width: host.offsetWidth, height: host.offsetHeight });
		svg.style.zIndex = seg.z;
		if (seg.z <= 0) host.insertBefore(svg, host.firstChild);
		else host.appendChild(svg);
		seg.svg = svg;
		let colour = '';
		if (seg.neutral) colour = '#1F1F1E';
		if (seg.blend) {
			// orange turns to ink just below the border
			const grad = svgEl('linearGradient', { id: 'trail-blend', gradientUnits: 'userSpaceOnUse', x1: 0, y1: 0, x2: 0, y2: 90 }, svgEl('defs', {}, svg));
			svgEl('stop', { offset: 0, 'stop-color': '#FF8A3D' }, grad);
			svgEl('stop', { offset: 1, 'stop-color': '#1F1F1E' }, grad);
			colour = 'url(#trail-blend)';
		}
		for (const l of seg.lines) {
			if (l.parts) {
				for (const part of l.parts) {
					part.node = svgEl('path', part.dash ? { class: 't-dash' } : {}, svg);
					part.node.style.strokeWidth = part.w;
				}
			} else l.node = svgEl('g', {}, svg);
			l.bits = [];
			l.ink = l.stroke || colour;
			for (const m of l.marks) {
				const [x, y] = m.p;
				m.node = m.type === 'summit'
					? svgEl('path', { d: 'M' + x + ' ' + (y - 8) + 'L' + (x + 7) + ' ' + (y + 6) + 'L' + (x - 7) + ' ' + (y + 6) + 'Z', class: 't-pad' }, svg)
					: svgEl('circle', { cx: x, cy: y, r: m.r }, svg);
				m.node.style.display = 'none';
			}
			l.shown = '';
		}
		segments.push(seg);
	}

	function put(l, to) {
		const key = to.toFixed(1);
		if (key !== l.shown) {
			l.shown = key;
			if (l.parts) {
				for (const part of l.parts) part.node.setAttribute('d', data(l, part.a, Math.min(to, part.b)));
			} else {
				// in short pieces, so a growing line only repaints the one at its tip
				for (let k = 0; k * BIT < to || k < l.bits.length; k++) {
					const end = Math.min(to, (k + 1) * BIT);
					if (!l.bits[k]) {
						l.bits[k] = { node: svgEl('path', l.cls ? { class: l.cls } : {}, l.node), d: '', end: 0, route: null };
						if (l.ink) l.bits[k].node.style.stroke = l.ink;
					}
					const bit = l.bits[k];
					if (bit.end === end && bit.route === l.pts) continue;
					bit.end = end;
					bit.route = l.pts;
					const d = data(l, k * BIT, end);
					if (d !== bit.d) bit.node.setAttribute('d', bit.d = d);
				}
			}
		}
		for (const m of l.marks) m.node.style.display = !m.off && to > 0.5 && to >= m.d - 0.5 ? '' : 'none';
	}

	// One pass down the page. The trail is one line with one tip: a piece waits for the one
	// above it, and offers itself whole while the one below is drawn.
	function tick(now) {
		frame = 0;
		// a first frame after rest counts as one ordinary frame
		// real time, so a slow computer does not make the line fall behind the reader
		const dt = last && now - last < 1000 ? Math.min(0.15, Math.max(0, now - last) / 1000) : 0.016;
		last = now;
		const vh = window.innerHeight;
		const full = !moving();
		let pending = false;
		const again = () => { pending = true; };
		const rects = new Map();
		for (const seg of segments) {
			if (seg.bulb && seg.bulb() !== seg.bulbAt) {
				rebuild();
				return;
			}
			rects.set(seg, (seg.rectOf || seg.host).getBoundingClientRect());
		}
		for (const [i, l] of chain.entries()) {
			const seg = l.seg;
			const rect = rects.get(seg);
			const away = rect.bottom < 0 || rect.top > vh;
			const env = { vh, full, dt, again, jump: full || away, tip: full ? Infinity : vh * TIP - rect.top };
			if (l.live) l.live(env);
			l.cur = Math.min(l.cur, l.len);
			let want = clamp(l.want ? l.want(env) : lengthAt(l, env.tip), 0, l.len);
			if (full) want = l.len;
			if (full || away) l.cur = want;
			else {
				const prev = !l.breaks && chain[i - 1];
				const next = chain[i + 1];
				if (prev && prev.cur < prev.len - 1 && prev.endY(rects.get(prev.seg)) > 0) want = 0;
				if (next && !next.breaks && want < l.cur && l.cur >= l.len - 1 && next.cur > 1 && lastAbove(next, vh - rects.get(next.seg).top) > 0) want = l.len;
				// what is off screen needs no animating
				if (want > l.cur) l.cur = Math.max(l.cur, Math.min(want, firstBelow(l, -rect.top)));
				else if (want < l.cur) l.cur = Math.max(want, Math.min(l.cur, lastAbove(l, vh - rect.top)));
				const most = (l.speed ? l.speed(l.cur) : SPEED) * dt;
				l.cur += clamp(want - l.cur, -most, most);
				if (Math.abs(want - l.cur) > 0.5) pending = true;
			}
			put(l, l.cur);
			if (l.after) l.after(l.cur, env);
		}
		if (pending) request();
		else last = 0;
	}
	function request() {
		if (!frame) frame = requestAnimationFrame(tick);
	}

	function build() {
		pending = 0;
		clear();
		const P = ports();
		for (const name of Object.keys(builders)) {
			let made;
			try {
				made = builders[name](P);
			} catch (error) {
				// one section that cannot be measured must not stop the rest
				console.warn('trail: ' + name, error);
				continue;
			}
			let n = 0;
			for (const seg of [].concat(made || [])) {
				if (!seg.host.offsetHeight) continue;
				if (seg.bulb) seg.bulbAt = seg.bulb();
				mount(seg);
				for (const l of seg.lines) {
					l.seg = seg;
					l.id = name + n++;
					l.cur = drawn.get(l.id) || 0;
					l.endY = rect => l.pts[l.pts.length - 1][1] + rect.top;
					// the two gaps meant to be there: the map route, and the popup
					l.breaks = (name === 'bridge' || name === 'pacey') && n === 1;
					chain.push(l);
				}
			}
		}
		built = shape();
		request();
	}

	// what a route depends on: the sizes and layouts of the sections
	function shape() {
		const parts = [root.clientWidth, globalThis.Draft.view().tall, root.className.includes('is-scrub'), still.matches];
		for (const node of document.querySelectorAll('main > section, main > div > section, .chalk-stage, .trek-head, .pm-track, .profile, .connect-run, .log-track')) parts.push(node.offsetHeight, node.offsetWidth);
		for (const node of document.querySelectorAll('.education, .pacey, .jungle, .connect, .coding')) parts.push(node.className);
		return parts.join();
	}

	let pending = 0;
	function rebuild() {
		if (!pending) pending = setTimeout(build, 60);
	}
	function check() {
		if (shape() !== built) rebuild();
	}

	addEventListener('scroll', request, { passive: true });
	// values other sections publish as their own animations run
	const told = new MutationObserver(request);
	for (const sel of ['.chalk-stage', '.code-stage']) {
		const node = $(sel);
		if (node) told.observe(node, { attributes: true, attributeFilter: ['style'] });
	}
	const pacey = $('.pacey');
	if (pacey) told.observe(pacey, { attributes: true, attributeFilter: ['class'] });
	const chartNode = $('.profile');
	if (chartNode) told.observe(chartNode, { childList: true, subtree: true, attributes: true, attributeFilter: ['cx'] });
	// a phone's toolbar sliding is a resize too, but nothing here depends on it
	addEventListener('resize', check);
	addEventListener('load', check);
	still.addEventListener('change', rebuild);
	document.addEventListener('closing:contour', rebuild);
	document.addEventListener('onecraft:thrown', () => setTimeout(check, 400));
	const sizes = new ResizeObserver(check);
	document.querySelectorAll('main section, .code-run, .chalk-stage, .trek-head, .pm-track, .profile, .log-track, .connect-run, .connect-words').forEach(node => sizes.observe(node));
	// the map data, fonts and idle-time builds settle after the scripts run
	const start = () => {
		build();
		setTimeout(check, 600);
		setTimeout(check, 2000);
	};
	(document.fonts ? document.fonts.ready : Promise.resolve()).then(() => setTimeout(start, 120));
})();
