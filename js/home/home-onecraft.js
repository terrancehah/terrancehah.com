// OneCraft: the program that the code page builds. A loader springs from the cursor
// and grows into its window, the comic plays one chapter for each stretch of scroll
// (why it exists, then drawn, forged, quenched, fought), and the window is thrown away.
(function () {
	'use strict';

	const section = document.querySelector('.plate');
	if (!section || !section.querySelector('.oc-canvas')) return;

	const root = document.documentElement;
	const stage = section.querySelector('.oc-stage');
	const canvas = section.querySelector('.oc-canvas');
	const panel = section.querySelector('.oc-panel');
	const caps = [...section.querySelectorAll('.oc-cap')];
	const capRow = section.querySelector('.oc-caps');
	const list = section.querySelector('.oc-weapons');
	const items = [...list.querySelectorAll('li')];
	const win = section.querySelector('.oc-window');
	const why = section.querySelector('.oc-why');
	const reasons = [...why.querySelectorAll('p')];
	const bar = section.querySelector('.oc-bar');
	const title = section.querySelector('.oc-title');
	const foot = section.querySelector('.oc-foot');
	const link = section.querySelector('.oc-play');
	const scrim = section.querySelector('.oc-scrim');
	const ctx = canvas.getContext('2d');
	if (!ctx || !win || !section.querySelector('.oc-loader')) return;
	const loader = section.querySelector('.oc-loader');
	const blocks = loader ? [...loader.querySelectorAll('.run-bar i')] : [];
	const percent = loader && loader.querySelector('.run-pct');
	const done = loader && loader.querySelector('.run-done');
	// said at once: the script after this one lays itself out under the popup
	section.classList.toggle('oc-live', root.classList.contains('is-scrub'));

	const INK = '#1b140f';
	const PAPER = '#f1e6cf';
	const SHEET = '#f8f0de';
	const RED = '#b53a22';
	const BLUE = '#2f4ba0';
	const GOLD = '#ffd36a';
	const CREAM = '#fff6e6';
	const PAD = 0; // the canvas covers exactly the window's content
	// the popup's scroll, in svh: the build, the reason, four chapters, a rest, the throw, a short tail
	const LENGTH = 278;
	const LOADING = 35;
	const CHAPTER = 34;
	const THROW_AT = 225 / LENGTH;
	const LOADED_AT = LOADING / LENGTH;
	// each chapter: where its film ends in the comic, and how long it takes to play
	const ENDS = [0, 0.375, 0.597, 0.715, 1];
	const SECONDS = [0, 2, 1.6, 1.3, 2];
	const MARKS = [0.09, 0.384, 0.602, 0.72]; // when each caption is stamped
	// the reason (chapter 0), in seconds: both lines are on the page, and struck out again
	const CARD_FULL = 1.05;
	const LEAVE = 0.56;
	// the loader, in seconds: it springs to the middle, fills, waits a beat, grows into the window
	const SPRUNG = 0.45;
	const GROW_AT = 2.6;
	const FULL = 3.1;
	// seconds against the percentage: uneven, as a real build is
	const STEPS = [[0.45, 0], [0.6, 7], [0.8, 9], [0.93, 31], [1.2, 38], [1.32, 56], [1.65, 61], [1.77, 83], [2.07, 91], [2.25, 100]];
	const RELEASE = 0.7; // seconds into the throw at which the window leaves the hand
	const BLOWS = [0.41, 0.47, 0.535];
	const LEVELS = [-60, 255, 640, 1080]; // how far up the sword is solid after each blow
	const TAU = Math.PI * 2;

	const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
	const ramp = (v, a, b) => clamp((v - a) / (b - a), 0, 1);
	const lerp = (a, b, t) => a + (b - a) * t;
	const smooth = t => t * t * (3 - 2 * t);
	const seeded = seed => () => {
		seed = (seed + 0x6D2B79F5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};

	// ---------- Brush primitives. Every subpath turns the same way, so overlaps never cancel ----------

	function poly(path, pts) {
		let area = 0;
		for (let i = 0; i < pts.length; i++) {
			const a = pts[i];
			const b = pts[(i + 1) % pts.length];
			area += a[0] * b[1] - b[0] * a[1];
		}
		if (area < 0) pts = pts.slice().reverse();
		path.moveTo(pts[0][0], pts[0][1]);
		for (let i = 1; i < pts.length; i++) path.lineTo(pts[i][0], pts[i][1]);
		path.closePath();
	}

	// an irregular blob: one dab of a loaded brush
	function stamp(path, x, y, r, rand, sides = 9, rough = 0.28) {
		const pts = [];
		for (let i = 0; i < sides; i++) {
			const a = i / sides * TAU;
			const k = r * (1 + (rand() - 0.5) * rough);
			pts.push([x + Math.cos(a) * k, y + Math.sin(a) * k]);
		}
		poly(path, pts);
	}

	// a tapered, slightly bent sliver from a to b: pen hatching, bristles, speed lines
	function sliver(path, a, b, w, bend = 0) {
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		const len = Math.hypot(dx, dy) || 1;
		const nx = -dy / len;
		const ny = dx / len;
		const at = (t, s) => [a[0] + dx * t + nx * (bend * Math.sin(Math.PI * t) + s), a[1] + dy * t + ny * (bend * Math.sin(Math.PI * t) + s)];
		poly(path, [a, at(0.28, w / 2), at(0.62, w * 0.36), b, at(0.62, -w * 0.24), at(0.28, -w * 0.46)]);
	}

	// points every `step` along a line, each with its direction and the length of its parent stroke
	function walk(pts, step) {
		const out = [];
		for (let i = 0; i < pts.length - 1; i++) {
			const [ax, ay] = pts[i];
			const [bx, by] = pts[i + 1];
			const len = Math.hypot(bx - ax, by - ay);
			if (!len) continue;
			const n = Math.max(1, Math.round(len / step));
			for (let j = 0; j < n; j++) out.push({ x: lerp(ax, bx, j / n), y: lerp(ay, by, j / n), dx: (bx - ax) / len, dy: (by - ay) / len, len, t: j / n });
		}
		const last = pts[pts.length - 1];
		if (out.length) out.push(Object.assign({}, out[out.length - 1], { x: last[0], y: last[1], t: 1 }));
		return out;
	}

	// a variable-width outline round a closed shape, as one fillable path
	function inkRing(path, shape, width, rand) {
		const pts = walk(shape.concat([shape[0]]), width * 0.34);
		let w = width;
		for (const p of pts) {
			w = clamp(w + (rand() - 0.5) * width * 0.2, width * 0.72, width * 1.32);
			const shadowSide = p.dy - p.dx > 0 ? 1.18 : 0.9;
			stamp(path, p.x + (rand() - 0.5) * width * 0.1, p.y + (rand() - 0.5) * width * 0.1, w * shadowSide / 2, rand, 7, 0.22);
		}
	}

	// ---------- The sword, in its own frame: x from pommel (0) to tip (1000) ----------

	let sword = null;

	function buildSword(raw) {
		const factor = y => y >= 556 ? 2.1 : y >= 488 ? 1.9 : y >= 466 ? 1.8 : y >= 300 ? 2.35 : 3;
		const shape = raw.map(([x, y]) => [(572 - y) / 480 * 1000, (x - 195) * factor(y) / 480 * 1000]);
		const rand = seeded(11);

		// one continuous stroke, pommel round to pommel, overshooting a little where it closes
		const run = walk(shape.concat([shape[0], shape[1], shape[2]]), 7);
		const stroke = [];
		let wob = 0;
		let press = 1;
		for (let i = 0; i < run.length; i++) {
			const p = run[i];
			const q = i / (run.length - 1);
			wob = wob * 0.86 + (rand() - 0.5) * 2.2;
			press = clamp(press + (rand() - 0.5) * 0.12, 0.8, 1.22);
			const fast = p.len > 260;
			const taper = Math.min(1, 0.34 + q * 16, 0.12 + (1 - q) * 11);
			const speed = fast ? 1 - 0.3 * Math.sin(Math.PI * p.t) : 1.14;
			stroke.push({ x: p.x - p.dy * wob, y: p.y + p.dx * wob, dx: p.dx, dy: p.dy, w: 33 * press * taper * speed, fast, t: p.t, seed: 1000 + i });
		}
		const drips = [0.06, 0.2, 0.47, 0.66, 0.86].map((q, i) => ({ q, len: 45 + rand() * 90, w: 9 + rand() * 8, i }));
		sword = { shape, stroke, drips };
	}

	function drawStroke(head) {
		const { stroke } = sword;
		const n = Math.floor(head * (stroke.length - 1));
		if (head <= 0) return;
		const body = new Path2D();
		const dry = new Path2D();
		const gaps = new Path2D();
		for (let i = 0; i <= n; i++) {
			const s = stroke[i];
			const rand = seeded(s.seed);
			stamp(body, s.x, s.y, s.w / 2, rand, 8, 0.3);
			if (s.fast && i > 2) {
				const edge = s.w * 0.62;
				// bristles flaring outside the line, and paper showing through inside it
				if (i % 5 === 0 && s.t > 0.2) sliver(dry, [s.x - s.dy * edge * (rand() + 0.35), s.y + s.dx * edge * (rand() + 0.35)], [s.x - s.dx * 42 - s.dy * edge, s.y - s.dy * 42 + s.dx * edge], 3 + rand() * 3);
				if (i % 9 === 4 && s.t > 0.45 && s.t < 0.94) {
					const o = (rand() - 0.5) * s.w * 0.6;
					sliver(gaps, [s.x - s.dy * o, s.y + s.dx * o], [s.x - s.dx * 55 - s.dy * o, s.y - s.dy * 55 + s.dx * o], 1.8 + rand() * 2);
				}
			}
			if (rand() < 0.025) stamp(dry, s.x + (rand() - 0.5) * 95, s.y + (rand() - 0.5) * 95, 2 + rand() * 5, rand, 6);
		}
		ctx.fillStyle = INK;
		ctx.fill(body);
		ctx.fill(dry);
		ctx.fillStyle = PAPER;
		ctx.fill(gaps);
		// drips run down the screen, whatever way the sword lies
		const down = [Math.sin(view.angle), Math.cos(view.angle)];
		const drip = new Path2D();
		for (const d of sword.drips) {
			const grow = smooth(ramp(head, d.q, d.q + 0.2));
			if (!grow) continue;
			const s = stroke[Math.floor(d.q * (stroke.length - 1))];
			const end = [s.x + down[0] * d.len * grow, s.y + down[1] * d.len * grow];
			const nx = -down[1] * d.w / 2;
			const ny = down[0] * d.w / 2;
			poly(drip, [[s.x + nx, s.y + ny], [end[0] + nx * 0.4, end[1] + ny * 0.4], [end[0] - nx * 0.4, end[1] - ny * 0.4], [s.x - nx, s.y - ny]]);
			stamp(drip, end[0], end[1], d.w * 0.5, seeded(d.i + 5));
		}
		ctx.fillStyle = INK;
		ctx.fill(drip);
		if (head < 1) {
			const s = stroke[n];
			const nib = new Path2D();
			stamp(nib, s.x, s.y, 31, seeded(3), 14, 0.14);
			sliver(nib, [s.x, s.y], [s.x - s.dx * 120, s.y - s.dy * 120], 36);
			ctx.fill(nib);
			const glint = new Path2D();
			stamp(glint, s.x - 9, s.y - 11, 7, seeded(4), 8);
			ctx.fillStyle = SHEET;
			ctx.fill(glint);
		}
	}

	// The finished object, painted once for each temper
	function paintSword(c, cool, shade) {
		const S = sword.shape;
		const rand = seeded(29);
		const fill = (pts, colour) => {
			const p = new Path2D();
			poly(p, pts);
			c.fillStyle = colour;
			c.fill(p);
		};
		const tool = (colour, make) => {
			const p = new Path2D();
			make(p);
			c.fillStyle = colour;
			c.fill(p);
		};
		// hard ink shadow
		fill(S.map(([x, y]) => [x + shade[0], y + shade[1]]), INK);
		fill(S, cool ? '#d3def0' : '#d9d3cb');
		const blade = S.slice(6, 11);
		const tip = S[8];
		const foot = [blade[0][0], 0];
		// shaded half
		fill([foot, blade[0], blade[1], tip], cool ? '#7f96c6' : '#948a86');
		// the edges: red hot from the forge, deep blue after the quench
		c.save();
		const clip = new Path2D();
		poly(clip, blade);
		c.clip(clip);
		for (const pts of [[blade[0], blade[1], tip], [blade[4], blade[3], tip]]) {
			for (let i = 0; i < 2; i++) {
				tool(cool ? '#3f63c4' : '#d8401f', p => sliver(p, pts[0], pts[1], 58));
				tool(cool ? '#3f63c4' : '#d8401f', p => sliver(p, pts[1], pts[2], 66));
				tool(cool ? '#a9c4ff' : '#ff9a2e', p => sliver(p, pts[0], pts[1], 24));
				tool(cool ? '#a9c4ff' : '#ff9a2e', p => sliver(p, pts[1], pts[2], 28));
			}
		}
		// highlight and ridge
		tool('#fffaf0', p => {
			sliver(p, [300, -30], [780, -36], 22, -4);
			sliver(p, [800, -40], [925, -20], 14);
		});
		tool(INK, p => {
			sliver(p, [230, 2], [890, -2], 13, 3);
			sliver(p, [260, 16], [700, 13], 5, -3);
			// crosshatching with an uneven pen, heavier by the guard and under the ridge
			for (let x = 240; x < 880; x += 21 + rand() * 9) {
				const deep = 1 - (x - 240) / 720;
				sliver(p, [x + rand() * 9, 12], [x + 28 + rand() * 20, 40 + deep * 36 + rand() * 12], 5 + rand() * 4, (rand() - 0.5) * 8);
				if (x < 430) sliver(p, [x + 38, 14 + rand() * 8], [x - 6, 48 + rand() * 24], 4 + rand() * 3, (rand() - 0.5) * 6);
			}
		});
		c.restore();
		// grip, guard, pommel
		const grip = [S[2], S[3], S[13], S[14]];
		fill(grip, '#8c3a24');
		tool(INK, p => { for (let x = 55; x < 165; x += 24) sliver(p, [x, -38], [x + 26, 38], 9 + rand() * 3, 5); });
		const guard = [S[3], S[4], S[5], S[6], S[10], S[11], S[12], S[13]];
		const pommel = [S[0], S[1], S[2], S[14], S[15], S[16]];
		for (const part of [guard, pommel]) {
			fill(part, GOLD);
			c.save();
			const own = new Path2D();
			poly(own, part);
			c.clip(own);
			fill([[-40, 8], [300, 8], [300, 220], [-40, 220]], '#c98f2c');
			tool(INK, p => { for (let y = 20; y < 200; y += 19) sliver(p, [part[0][0] - 22, y], [part[0][0] + 44, y + 24], 5); });
			tool('#fff6e6', p => sliver(p, [part[0][0] + 12, -140], [part[0][0] + 16, -22], 10));
			c.restore();
		}
		// heavy outline, one ring round the whole and one per fitting
		tool(INK, p => {
			inkRing(p, S, 25, seeded(41));
			inkRing(p, guard, 15, seeded(43));
			inkRing(p, pommel, 13, seeded(47));
		});
	}

	// ---------- The six weapons, drawn from the same outlines ----------

	const LOOKS = {
		sword: { wide: 2.1, fill: '#d3def0', dark: '#7f96c6' },
		mace: { wide: 1.3, fill: '#c9c4bd', dark: '#8d8279' },
		spear: { wide: 2.1, fill: '#d9a25b', dark: '#a8702f' },
		scythe: { wide: 1.05, fill: '#b9a6dc', dark: '#7d62b0' },
		wand: { wide: 1.7, fill: GOLD, dark: '#c98f2c' },
		bow: { wide: 1.12, fill: '#d2663f', dark: '#963a21' }
	};
	const pathText = pts => 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') + 'Z';
	const weapons = [];

	function ringText(shape, width, rand) {
		const pts = walk(shape.concat([shape[0]]), 11);
		let w = width;
		let d = '';
		for (let i = 0; i < pts.length - 1; i++) {
			const a = pts[i];
			const b = pts[i + 1];
			const next = clamp(w + (rand() - 0.5) * width * 0.35, width * 0.7, width * 1.4);
			const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
			const nx = -(b.y - a.y) / len;
			const ny = (b.x - a.x) / len;
			const tx = (b.x - a.x) / len * 2;
			const ty = (b.y - a.y) / len * 2;
			d += pathText([[a.x - tx + nx * w / 2, a.y - ty + ny * w / 2], [a.x - tx - nx * w / 2, a.y - ty - ny * w / 2], [b.x + tx - nx * next / 2, b.y + ty - ny * next / 2], [b.x + tx + nx * next / 2, b.y + ty + ny * next / 2]]);
			w = next;
		}
		return d;
	}

	function buildWeapons(shapes) {
		const NS = 'http://www.w3.org/2000/svg';
		const node = (name, attrs, parent) => {
			const n = document.createElementNS(NS, name);
			for (const key in attrs) n.setAttribute(key, attrs[key]);
			parent.appendChild(n);
			return n;
		};
		items.forEach((li, i) => {
			const kind = li.dataset.weapon;
			const look = LOOKS[kind];
			const raw = shapes[kind];
			if (!look || !raw) return;
			const xs = raw.map(p => p[0]);
			const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
			const bottom = Math.max(...raw.map(p => p[1]));
			const pts = raw.map(p => [mid + (p[0] - mid) * look.wide, p[1]]);
			const box = [mid - 130, bottom - 530, 260, 560];
			const d = pathText(pts);
			const ink = ringText(pts, 12, seeded(60 + i));
			const svg = document.createElementNS(NS, 'svg');
			svg.setAttribute('viewBox', box.join(' '));
			svg.setAttribute('aria-hidden', 'true');
			svg.setAttribute('focusable', 'false');
			node('path', { d, fill: INK, stroke: INK, 'stroke-width': 10, transform: 'translate(15 12)' }, svg);
			node('path', { d, fill: look.fill }, svg);
			const clip = node('clipPath', { id: 'oc-half-' + kind }, svg);
			node('rect', { x: mid, y: box[1], width: 200, height: box[3] }, clip);
			node('path', { d, fill: look.dark, 'clip-path': 'url(#oc-half-' + kind + ')' }, svg);
			node('path', { d: ink, fill: INK }, svg);
			li.prepend(svg);
			weapons.push({ li, svg, box, d, ink, look, mid });
		});
	}

	// ---------- Layout ----------

	const view = { W: 0, H: 0, dpr: 1, live: false, tall: false, angle: -0.55, draw: null, hold: null };
	let paper = null;
	let frameArt = null;
	let shapes = null;
	let solids = null;

	const surface = (w, h) => {
		const c = document.createElement('canvas');
		c.width = Math.max(1, Math.ceil(w));
		c.height = Math.max(1, Math.ceil(h));
		return c;
	};
	// an offscreen sheet the size of the visible canvas, drawn in panel coordinates
	const sheet = () => {
		const c = surface(canvas.width, canvas.height);
		const g = c.getContext('2d');
		g.setTransform(view.dpr, 0, 0, view.dpr, PAD * view.dpr, PAD * view.dpr);
		return [c, g];
	};
	const blit = img => ctx.drawImage(img, -PAD, -PAD, view.W + PAD * 2, view.H + PAD * 2);

	function fit(rect) {
		const cos = Math.cos(view.angle);
		const sin = Math.sin(view.angle);
		const pts = sword.shape.map(([x, y]) => [x * cos - y * sin, x * sin + y * cos]);
		const xs = pts.map(p => p[0]);
		const ys = pts.map(p => p[1]);
		const [x0, x1, y0, y1] = [Math.min(...xs) - 30, Math.max(...xs) + 30, Math.min(...ys) - 30, Math.max(...ys) + 30];
		const s = Math.max(0.08, Math.min((rect[2] - rect[0]) / (x1 - x0), (rect[3] - rect[1]) / (y1 - y0)));
		return { s, x: (rect[0] + rect[2]) / 2 - (x0 + x1) / 2 * s, y: (rect[1] + rect[3]) / 2 - (y0 + y1) / 2 * s };
	}

	// the page's edge, its brushed frame and the room inside the frame
	function buildShapes() {
		const { W, H } = view;
		const small = Math.min(W, H) < 420;
		const m = small ? 8 : 13;
		const rand = seeded(9);
		const ring = (inset, jitter, step) => {
			const pts = [];
			const corners = [[inset, inset], [W - inset, inset], [W - inset, H - inset], [inset, H - inset]];
			corners.forEach((a, i) => {
				const b = corners[(i + 1) % 4];
				const n = Math.max(2, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
				const bow = (rand() - 0.5) * jitter * 3;
				for (let j = 0; j < n; j++) {
					const t = j / n;
					const push = (rand() - 0.5) * jitter + Math.sin(Math.PI * t) * bow;
					pts.push([lerp(a[0], b[0], t) + (i % 2 ? push : 0), lerp(a[1], b[1], t) + (i % 2 ? 0 : push)]);
				}
			});
			return pts;
		};
		const line = ring(m, small ? 2.5 : 3.5, 60);
		const inner = new Path2D();
		poly(inner, line);
		const width = small ? 6 : 9;
		const dabs = walk(line.concat([line[0], line[1]]), width * 0.34);
		let w = width;
		for (const d of dabs) {
			w = clamp(w + (rand() - 0.5) * width * 0.24, width * 0.7, width * 1.4);
			d.w = w;
		}
		shapes = { inner, dabs, width, m };
	}

	function layout() {
		view.live = root.classList.contains('is-scrub');
		section.classList.toggle('oc-live', view.live);
		// decided by the window, not the panel, whose own size depends on the answer
		view.tall = globalThis.innerWidth < 600 || globalThis.innerHeight > globalThis.innerWidth;
		section.classList.toggle('oc-tall', view.tall);
		const W = panel.clientWidth;
		const H = panel.clientHeight;
		if (!W || !H) return false;
		view.W = W;
		view.H = H;
		why.style.top = view.live ? panel.offsetTop + 'px' : '';
		why.style.height = view.live ? H + 'px' : '';
		view.dpr = Math.min(2, globalThis.devicePixelRatio || 1);
		canvas.width = Math.round((W + PAD * 2) * view.dpr);
		canvas.height = Math.round((H + PAD * 2) * view.dpr);
		solids = null;
		paper = null;
		frameArt = null;
		buildShapes();

		const listTop = list.offsetTop || H * 0.6;
		const m = shapes.m + 10;
		// the row of captions keeps the top of the page; the drawing starts under it
		view.top = (capRow.offsetTop + capRow.offsetHeight || 80) + 6;
		// lie the sword along whatever room is left above the weapons
		view.angle = -clamp(Math.atan2(listTop - view.top, W * 0.8), view.tall ? 0.45 : 0.4, view.tall ? 1 : 0.68);
		view.draw = fit([W * 0.08, view.top, W * 0.92, H - m]);
		view.hold = fit([m, view.top, W - m, listTop - 4]);
		if (!view.live) view.draw = view.hold;
		return true;
	}

	// the sword painted whole, once red from the forge and once quenched
	function buildSolids() {
		const res = Math.min(1.6, Math.max(view.draw.s, view.hold.s) * view.dpr);
		const off = 20;
		const angle = view.angle;
		const shade = [off * (Math.cos(angle) + Math.sin(angle)), off * (Math.cos(angle) - Math.sin(angle))];
		const make = cool => {
			const c = surface(1120 * res, 480 * res);
			const g = c.getContext('2d');
			g.setTransform(res, 0, 0, res, 60 * res, 240 * res);
			paintSword(g, cool, shade);
			return c;
		};
		solids = { hot: make(false), cool: make(true) };
	}

	// ---------- The page itself ----------

	function buildPaper() {
		const { W, H } = view;
		const [c, g] = sheet();
		const rand = seeded(7);
		g.fillStyle = PAPER;
		g.fillRect(0, 0, W, H);
		g.save();
		g.clip(shapes.inner);
		g.fillStyle = 'rgba(94, 82, 69, 0.07)';
		for (let x = -H; x < W; x += 13) {
			g.beginPath();
			g.moveTo(x, H);
			g.lineTo(x + 1.6, H);
			g.lineTo(x + H + 1.6, 0);
			g.lineTo(x + H, 0);
			g.fill();
		}
		const dots = new Path2D();
		for (let i = 0; i < 160; i++) stamp(dots, rand() * W, rand() * H, 0.5 + rand() * 1.3, rand, 5);
		g.fillStyle = 'rgba(27, 20, 15, 0.35)';
		g.fill(dots);
		g.restore();
		paper = c;
	}

	// the ink frame, brushed on round the page in one go
	function paintFrame(g, t) {
		const { dabs, width } = shapes;
		const n = Math.floor(t * (dabs.length - 1));
		if (!t) return;
		const ink = new Path2D();
		const rand = seeded(15);
		for (let i = 0; i <= n; i++) {
			const d = dabs[i];
			stamp(ink, d.x, d.y, d.w / 2 * Math.min(1, 0.4 + i / 30), rand, 7, 0.3);
			if (i % 23 === 11) sliver(ink, [d.x - d.dy * width * 0.8, d.y + d.dx * width * 0.8], [d.x - d.dy * width * 0.9 - d.dx * 34, d.y + d.dx * width * 0.9 - d.dy * 34], 2.5);
		}
		if (t < 1) stamp(ink, dabs[n].x, dabs[n].y, width * 1.15, seeded(3), 12, 0.15);
		g.fillStyle = INK;
		g.fill(ink);
	}

	function drawFrame(t) {
		if (t < 1) return paintFrame(ctx, t);
		if (!frameArt) {
			const [c, g] = sheet();
			paintFrame(g, 1);
			frameArt = c;
		}
		blit(frameArt);
	}

	function paintWeapons(g, base) {
		for (const w of weapons) {
			const r = w.svg.getBoundingClientRect();
			const s = Math.min(r.width / w.box[2], r.height / w.box[3]);
			g.save();
			g.translate(r.left - base.left + (r.width - w.box[2] * s) / 2, r.top - base.top + (r.height - w.box[3] * s) / 2);
			g.scale(s, s);
			g.translate(-w.box[0], -w.box[1]);
			g.save();
			g.translate(15, 12);
			g.fillStyle = INK;
			g.fill(new Path2D(w.d));
			g.restore();
			g.fillStyle = w.look.fill;
			g.fill(new Path2D(w.d));
			g.fillStyle = w.look.dark;
			g.save();
			g.beginPath();
			g.rect(w.mid, w.box[1], 200, w.box[3]);
			g.clip();
			g.fill(new Path2D(w.d));
			g.restore();
			g.fillStyle = INK;
			g.fill(new Path2D(w.ink));
			g.restore();
		}
	}

	// ---------- Scene pieces ----------

	const dprSet = () => ctx.setTransform(view.dpr, 0, 0, view.dpr, PAD * view.dpr, PAD * view.dpr);

	// where the sword sits on screen at progress p
	function swordAt(p) {
		const t = smooth(ramp(p, 0.715, 0.775));
		const at = {
			s: lerp(view.draw.s, view.hold.s, t),
			x: lerp(view.draw.x, view.hold.x, t),
			y: lerp(view.draw.y, view.hold.y, t),
			a: view.angle
		};
		// the swing: wind back, then one hard cut, about the grip
		const back = smooth(ramp(p, 0.89, 0.91));
		const cut = ramp(p, 0.912, 0.928);
		const turn = view.live ? -0.38 * back + 1.25 * cut * cut : 0;
		if (turn) {
			const gx = at.x + Math.cos(at.a) * 110 * at.s;
			const gy = at.y + Math.sin(at.a) * 110 * at.s;
			at.a += turn;
			at.x = gx - Math.cos(at.a) * 110 * at.s;
			at.y = gy - Math.sin(at.a) * 110 * at.s;
		}
		return at;
	}

	const onScreen = (at, x, y) => [at.x + (x * Math.cos(at.a) - y * Math.sin(at.a)) * at.s, at.y + (x * Math.sin(at.a) + y * Math.cos(at.a)) * at.s];

	function front(path, x, dir) {
		// a ragged edge across the blade; everything on the dir side of x
		const rand = seeded(83);
		const pts = [[x + dir * 1500, -260]];
		for (let y = -260; y <= 260; y += 26) pts.push([x + (rand() - 0.5) * 55, y]);
		pts.push([x + dir * 1500, 260]);
		poly(path, pts);
	}

	function drawSword(p) {
		const at = swordAt(p);
		ctx.save();
		ctx.translate(at.x, at.y);
		ctx.rotate(at.a);
		ctx.scale(at.s, at.s);

		let level = LEVELS[0];
		BLOWS.forEach((b, i) => { level = lerp(level, LEVELS[i + 1], ramp(p, b, b + 0.01)); });
		const cooled = view.live ? lerp(1100, -80, ramp(p, 0.612, 0.7)) : -80;

		if (level < 1080) {
			ctx.save();
			// what is already forged no longer shows the drawn line
			if (level > LEVELS[0]) {
				const ahead = new Path2D();
				front(ahead, level, 1);
				ctx.clip(ahead);
			}
			drawStroke(ramp(p, 0.09, 0.372));
			ctx.restore();
		}
		if (level > LEVELS[0]) {
			if (!solids) buildSolids();
			const layer = (img, clipAt, dir) => {
				ctx.save();
				if (clipAt !== null) {
					const clip = new Path2D();
					front(clip, clipAt, dir);
					ctx.clip(clip);
				}
				ctx.drawImage(img, -60, -240, 1120, 480);
				ctx.restore();
			};
			if (cooled > 1080) layer(solids.hot, level < 1080 ? level : null, -1);
			else if (cooled < -60) layer(solids.cool, null);
			else {
				layer(solids.hot, cooled, -1);
				layer(solids.cool, cooled, 1);
			}
		}
		if (cooled < 1090 && cooled > -70) drawWave(cooled, ramp(p, 0.612, 0.7));
		ctx.restore();
		return at;
	}

	// the quenching water: three curling crests with foam, inked
	function drawWave(x, t) {
		const rand = seeded(91);
		const crest = (dx, reach, colour) => {
			const pts = [];
			for (let i = 0; i <= 24; i++) {
				const y = -reach + i * reach / 12;
				const curl = Math.sin(i * 1.4 + t * 24) * 28;
				pts.push([x + dx - 10 + curl, y]);
			}
			for (let i = 24; i >= 0; i--) {
				const y = -reach + i * reach / 12;
				const belly = Math.sin(Math.PI * i / 24);
				pts.push([x + dx + 30 + belly * 70 + Math.sin(i * 2.3 - t * 30) * 20, y]);
			}
			const p = new Path2D();
			poly(p, pts);
			ctx.fillStyle = colour;
			ctx.fill(p);
			const ink = new Path2D();
			inkRing(ink, pts, 13, seeded(92));
			ctx.fillStyle = INK;
			ctx.fill(ink);
		};
		crest(42, 185, BLUE);
		crest(4, 145, '#6f8fd8');
		const ink = new Path2D();
		const foam = new Path2D();
		for (let i = 0; i < 26; i++) {
			const fx = x - 25 + rand() * 100 + Math.sin(t * 40 + i) * 14;
			const fy = (rand() - 0.5) * 360;
			const r = 6 + rand() * 13;
			stamp(ink, fx, fy, r + 6, rand, 10, 0.12);
			stamp(foam, fx, fy, r, rand, 10, 0.12);
		}
		ctx.fillStyle = INK;
		ctx.fill(ink);
		ctx.fillStyle = SHEET;
		ctx.fill(foam);
	}

	function drawSteam(p, at) {
		const fade = 1 - ramp(p, 0.72, 0.755);
		if (p < 0.615 || !fade) return;
		const k = clamp(at.s, 0.35, 1.3);
		const rand = seeded(101);
		for (let i = 0; i < 11; i++) {
			const u = 1000 - i * 82;
			const born = lerp(0.612, 0.7, i / 12);
			const age = ramp(p, born, born + 0.07);
			const [x, y] = onScreen(at, u, (rand() - 0.5) * 160);
			const sway = rand() * TAU;
			if (!age || age >= 1) continue;
			// a curl: puffs shrinking along a rising spiral, ink first so they share one outline
			const puffs = [];
			for (let j = 0; j < 9; j++) {
				const q = j / 8;
				const turn = sway + q * 4.6 + age * 2;
				puffs.push([x + Math.sin(turn) * 34 * k * q, y - (age * 150 + q * 85) * k, (24 - q * 18) * k * Math.sin(Math.PI * clamp(age * 0.9 + 0.08, 0, 1)) * fade]);
			}
			const ink = new Path2D();
			const white = new Path2D();
			for (const [px, py, r] of puffs) {
				if (r < 1.5) continue;
				stamp(ink, px, py, r + 5 * k, seeded(i), 14, 0.08);
				stamp(white, px, py, r, seeded(i), 14, 0.08);
			}
			ctx.fillStyle = INK;
			ctx.fill(ink);
			ctx.fillStyle = SHEET;
			ctx.fill(white);
		}
	}

	function drawAura(p, at) {
		const shown = view.live ? ramp(p, 0.65, 0.72) : 1;
		if (!shown) return;
		const rand = seeded(131);
		const k = clamp(at.s, 0.4, 1.3);
		const ink = new Path2D();
		const ice = new Path2D();
		for (let i = 0; i < 24; i++) {
			const u = 250 + rand() * 800;
			const side = i % 2 ? 1 : -1;
			const v = side * (125 + rand() * 105);
			const r = (7 + rand() * 13) * k * smooth(clamp(shown * 2.4 - rand() * 1.4, 0, 1));
			const spin = rand() * 2 + p * 9;
			if (r < 2) continue;
			const [x, y] = onScreen(at, u, v);
			for (let arm = 0; arm < 3; arm++) {
				const a = spin + arm * Math.PI / 3;
				const c = Math.cos(a);
				const s = Math.sin(a);
				const diamond = (path, len, wide) => poly(path, [[x + c * len, y + s * len], [x - s * wide, y + c * wide], [x - c * len, y - s * len], [x + s * wide, y - c * wide]]);
				diamond(ink, r + 4, r * 0.24 + 3.4);
				diamond(ice, r, r * 0.22);
			}
		}
		ctx.fillStyle = INK;
		ctx.fill(ink);
		ctx.fillStyle = '#b9d0ff';
		ctx.fill(ice);
	}

	// ---------- Blows: timed, thrown away when done ----------

	let blows = [];

	function star(path, x, y, outer, inner, points, rand) {
		const pts = [];
		for (let i = 0; i < points * 2; i++) {
			const a = i / points * Math.PI + 0.2;
			const r = (i % 2 ? inner : outer) * (0.75 + rand() * 0.5);
			pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r]);
		}
		poly(path, pts);
	}

	const hitPoint = (i, at) => onScreen(at, [120, 450, 780][i], [-70, -80, -55][i]);

	function drawBlow(blow, now, at) {
		const t = (now - blow.t0) / 1000;
		if (t < 0 || t > 0.9) return;
		const [x, y] = hitPoint(blow.i, at);
		const k = clamp(Math.min(view.W, view.H) / 650, 0.45, 1) * (blow.i === 2 ? 1.3 : 1);
		const within = draw => {
			ctx.save();
			ctx.clip(shapes.inner);
			draw();
			ctx.restore();
		};
		within(() => {
		if (t < 0.34) {
			const grow = Math.min(1, t / 0.07);
			const lines = new Path2D();
			const rand = seeded(300 + blow.i);
			for (let i = 0; i < 18; i++) {
				const a = i / 18 * TAU + rand() * 0.25;
				const r0 = (105 + t * 420) * k;
				const r1 = r0 + (80 + rand() * 170) * k * (1 - t / 0.34);
				sliver(lines, [x + Math.cos(a) * r1, y + Math.sin(a) * r1], [x + Math.cos(a) * r0, y + Math.sin(a) * r0], (10 + rand() * 12) * k);
			}
			ctx.fillStyle = INK;
			ctx.fill(lines);
			const size = 125 * k * grow * (1 - ramp(t, 0.2, 0.34));
			for (const [colour, mul] of [[INK, 1.16], [GOLD, 1], ['#fffaf0', 0.52]]) {
				const burst = new Path2D();
				star(burst, x, y, size * mul, size * mul * 0.46, 11, seeded(310 + blow.i));
				ctx.fillStyle = colour;
				ctx.fill(burst);
			}
		}
		});
		const rand = seeded(400 + blow.i);
		const ink = new Path2D();
		const gold = new Path2D();
		const red = new Path2D();
		for (let i = 0; i < 54; i++) {
			const a = -Math.PI / 2 + (rand() - 0.5) * 4.6;
			const v = (260 + rand() * 720) * k;
			const life = 0.4 + rand() * 0.5;
			const size = (5 + rand() * 11) * k;
			const colour = rand() < 0.6 ? gold : red;
			if (t > life) continue;
			const vx = Math.cos(a) * v;
			const vy = Math.sin(a) * v + 1500 * k * t;
			const px = x + vx * t;
			const py = y + Math.sin(a) * v * t + 750 * k * t * t;
			const len = Math.hypot(vx, vy) || 1;
			const dx = vx / len;
			const dy = vy / len;
			const s = size * (1 - t / life * 0.6);
			const shard = (path, long, wide) => poly(path, [[px + dx * long, py + dy * long], [px - dy * wide, py + dx * wide], [px - dx * long * 1.7, py - dy * long * 1.7], [px + dy * wide, py - dx * wide]]);
			shard(ink, s * 1.5 + 4, s * 0.55 + 3);
			shard(colour, s * 1.5, s * 0.55);
		}
		ctx.fillStyle = INK;
		ctx.fill(ink);
		ctx.fillStyle = GOLD;
		ctx.fill(gold);
		ctx.fillStyle = '#e8572f';
		ctx.fill(red);
	}

	function drawClang(p, at, now) {
		if (p < BLOWS[2] || p > 0.598) return;
		const blow = blows.find(b => b.i === 2);
		const t = blow ? (now - blow.t0) / 220 : 1;
		const pop = t < 1 ? 1 + (1 - t) * 0.8 : 1;
		const size = clamp(Math.min(view.W * 0.15, view.H * 0.22), 46, 140);
		let [x, y] = hitPoint(2, at);
		x = clamp(x - size * 0.6, size * 1.4, view.W - size * 1.4);
		y = clamp(y - size * 0.75, view.top + size * 0.6, view.H - size * 0.6);
		ctx.save();
		ctx.translate(x, y);
		ctx.rotate(-0.13);
		ctx.scale(pop, pop);
		ctx.font = size + 'px Bangers, Impact, sans-serif';
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.lineJoin = 'round';
		ctx.fillStyle = INK;
		ctx.strokeStyle = INK;
		ctx.lineWidth = size * 0.17;
		ctx.strokeText('CLANG!', size * 0.07, size * 0.08);
		ctx.strokeText('CLANG!', 0, 0);
		ctx.fillStyle = RED;
		ctx.fillText('CLANG!', 0, 0);
		ctx.fillStyle = GOLD;
		ctx.fillText('CLANG!', -size * 0.022, -size * 0.028);
		ctx.restore();
	}

	// ---------- The slash ----------

	// low enough on the left to pass under the captions
	const cutLine = () => ({ a: [-view.W * 0.04, view.H * 0.32], b: [view.W * 1.04, view.H * 0.84] });

	// one bold gash that stays; the speed lines around it flash and go
	function drawSlash(t, flash) {
		if (!t) return;
		const { a, b } = cutLine();
		const head = smooth(t);
		const end = [lerp(a[0], b[0], head), lerp(a[1], b[1], head)];
		const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
		const dx = (b[0] - a[0]) / len;
		const dy = (b[1] - a[1]) / len;
		const at = (q, off) => [a[0] + dx * q * len - dy * off, a[1] + dy * q * len + dx * off];
		const big = clamp(Math.min(view.W, view.H) * 0.075, 18, 44);
		const lip = new Path2D();
		sliver(lip, at(0.02, big * 0.42), at(head * 0.98, big * 0.42), big * 0.6, -big * 0.2);
		ctx.fillStyle = CREAM;
		ctx.fill(lip);
		const ink = new Path2D();
		sliver(ink, a, end, big, -big * 0.25);
		const rand = seeded(61);
		for (let i = 0; i < 26; i++) {
			const q = 0.08 + rand() * 0.84;
			const off = (rand() - 0.5) * big * 0.7;
			const out = (rand() < 0.5 ? -1 : 1) * big * (0.5 + rand() * 1.1);
			if (q > head) continue;
			// splinters torn out of the edge, and drops thrown off it
			sliver(ink, at(q, off), at(q + (10 + rand() * 30) / len, out), 4 + rand() * 7);
			stamp(ink, ...at(q + rand() * 0.04, out * 1.5), 1.5 + rand() * rand() * 7, rand, 7);
		}
		if (flash > 0) {
			for (let i = 0; i < 18; i++) {
				const off = (rand() - 0.5) * big * 8;
				const from = rand() * 0.7;
				const to = Math.min(head, from + 0.12 + rand() * 0.35);
				if (to - from > 0.02) sliver(ink, at(from, off), at(to, off), (2 + rand() * 10) * flash);
			}
		}
		ctx.fillStyle = INK;
		ctx.fill(ink);
	}

	// ---------- One frame ----------

	function drawPicture(p, now) {
		if (!paper) buildPaper();
		let jx = 0;
		let jy = 0;
		for (const blow of blows) {
			const t = (now - blow.t0) / 1000;
			if (t >= 0 && t < 0.35) {
				const amp = (blow.i === 2 ? 8 : 5) * Math.exp(-t * 11);
				jx += Math.sin(t * 95) * amp * 0.6;
				jy += Math.cos(t * 80) * amp;
			}
		}
		ctx.save();
		ctx.translate(jx, jy);
		blit(paper);
		ctx.save();
		ctx.clip(shapes.inner);
		const at = drawSword(p);
		drawSteam(p, at);
		drawAura(p, at);
		ctx.restore();
		drawFrame(view.live ? ramp(p, 0.004, 0.082) : 1);
		for (const blow of blows) drawBlow(blow, now, at);
		drawClang(p, at, now);
		if (view.live) drawSlash(ramp(p, 0.916, 0.94), 1 - ramp(p, 0.945, 0.985));
		ctx.restore();
	}

	function paintCanvas(p, now) {
		dprSet();
		ctx.clearRect(0, 0, view.W, view.H);
		drawPicture(p, now);
	}

	const put = (node, opacity, transform) => {
		node.style.opacity = opacity.toFixed(3);
		node.style.transform = transform || 'none';
		// never 'visible': that would show through the hidden window after the throw
		node.style.visibility = opacity < 0.01 ? 'hidden' : '';
	};

	function paintWordsLive(p) {
		// each caption is stamped into its own place and stays; the newest is red and largest
		const now = MARKS.filter(m => p >= m).length - 1;
		caps.forEach((cap, i) => {
			const from = MARKS[i];
			const k = ramp(p, from, from + 0.014);
			const scale = lerp(1.6, 1, k * k) * (i === now ? 1 : 0.86);
			const burst = ramp(p, from, from + 0.006) * (1 - ramp(p, from + 0.018, from + 0.034));
			put(cap, p >= from ? Math.min(1, 0.25 + k * 3) : 0, 'scale(' + scale.toFixed(3) + ') rotate(' + [-3, 2, -2, 3][i] + 'deg)');
			cap.classList.toggle('oc-now', i === now);
			cap.style.setProperty('--oc-burst', burst.toFixed(3));
		});
		items.forEach((li, i) => {
			const k = ramp(p, 0.752 + i * 0.008, 0.772 + i * 0.008);
			put(li, k, 'translateY(' + ((1 - k) * 40).toFixed(1) + 'px) rotate(' + ((i % 2 ? 2.5 : -2.5) + (1 - k) * 14).toFixed(2) + 'deg)');
		});
	}

	function clearWords() {
		for (const node of caps.concat(items)) {
			node.style.opacity = '';
			node.style.transform = '';
			node.style.visibility = '';
			node.classList.remove('oc-now');
		}
	}

	// ---------- The throw: the window goes limp in someone's fist ----------

	let toss = null;

	function rounded(g, x, y, w, h, r) {
		g.beginPath();
		g.moveTo(x + r, y);
		g.lineTo(x + w - r * 1.4, y);
		g.quadraticCurveTo(x + w, y, x + w, y + r);
		g.lineTo(x + w, y + h - r * 1.3);
		g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
		g.lineTo(x + r * 1.2, y + h);
		g.quadraticCurveTo(x, y + h, x, y + h - r);
		g.lineTo(x, y + r * 0.9);
		g.quadraticCurveTo(x, y, x + r, y);
		g.closePath();
	}

	// the window as it stands, painted by hand so it can be cut up
	function paintWindow() {
		const margin = 20;
		win.style.transform = 'none';
		const base = win.getBoundingClientRect();
		const dpr = view.dpr;
		const c = surface((base.width + margin * 2) * dpr, (base.height + margin * 2) * dpr);
		const g = c.getContext('2d');
		g.setTransform(dpr, 0, 0, dpr, margin * dpr, margin * dpr);
		const box = node => {
			const r = node.getBoundingClientRect();
			return { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
		};
		const words = (node, text, colour) => {
			const r = box(node);
			const style = getComputedStyle(node);
			g.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
			g.textAlign = 'center';
			g.textBaseline = 'middle';
			g.fillStyle = colour;
			g.fillText(text, r.x + r.w / 2, r.y + r.h / 2);
		};
		const plate = (x, y, w, h, r, fill, line, stroke) => {
			rounded(g, x, y, w, h, r);
			g.fillStyle = fill;
			g.fill();
			if (!line) return;
			g.strokeStyle = stroke || INK;
			g.lineWidth = line;
			g.stroke();
		};
		const W = base.width;
		const H = base.height;
		plate(3, 5, W + 10, H + 10, 18, '#081127');
		plate(-7, -7, W + 14, H + 14, 18, PAPER);
		plate(2, 2, W - 4, H - 4, 13, PAPER);
		const top = box(bar);
		g.fillStyle = SHEET;
		g.fillRect(top.x, top.y, top.w, top.h);
		g.fillStyle = INK;
		g.fillRect(top.x, top.y + top.h - 4, top.w, 4);
		words(title, 'OneCraft', INK);
		const content = box(panel);
		g.drawImage(canvas, content.x, content.y, content.w, content.h);
		caps.forEach((cap, i) => {
			const span = cap.querySelector('span');
			const r = box(span);
			plate(r.x + 4, r.y + 4, r.w, r.h, 9, INK);
			plate(r.x, r.y, r.w, r.h, 9, SHEET, 3);
			words(span, span.textContent, i === caps.length - 1 ? RED : INK);
		});
		paintWeapons(g, base);
		const low = box(foot);
		g.fillStyle = INK;
		g.fillRect(low.x, low.y, low.w, 4);
		const button = box(link);
		plate(button.x - 3, button.y - 3, button.w + 6, button.h + 6, 12, PAPER);
		plate(button.x, button.y, button.w, button.h, 10, RED, 3);
		words(link, 'Play OneCraft', CREAM);
		rounded(g, 2, 2, W - 4, H - 4, 13);
		g.strokeStyle = INK;
		g.lineWidth = 5;
		g.stroke();
		return { image: c, base, margin, cuts: [-margin, top.y + top.h, content.y + content.h * 0.25, content.y + content.h * 0.5, content.y + content.h * 0.75, low.y, H + margin] };
	}

	function buildToss(now) {
		const shot = paintWindow();
		const { base, margin, cuts, image } = shot;
		const W = globalThis.innerWidth;
		const H = globalThis.innerHeight;
		const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
		const layer = document.createElement('canvas');
		layer.className = 'oc-toss';
		layer.setAttribute('aria-hidden', 'true');
		layer.width = Math.round(W * dpr);
		layer.height = Math.round(H * dpr);
		layer.style.cssText = 'position:fixed;left:0;top:0;width:' + W + 'px;height:' + H + 'px;z-index:2147483000;pointer-events:none';
		document.body.appendChild(layer);
		// two points on every cut line; neighbouring slices share them, so the chain never parts
		const points = [];
		for (const y of cuts) {
			for (const x of [-margin, base.width + margin]) points.push({ x: base.left + x, y: base.top + y, px: base.left + x, py: base.top + y });
		}
		const links = [];
		const join = (a, b, stiff, limit) => links.push({ a, b, stiff, limit, rest: Math.hypot(points[a].x - points[b].x, points[a].y - points[b].y) });
		for (let row = 0; row < cuts.length; row++) {
			const l = row * 2;
			join(l, l + 1, 0.9, 0.12);
			if (row === cuts.length - 1) continue;
			join(l, l + 2, 0.8, 0.15);
			join(l + 1, l + 3, 0.8, 0.15);
			join(l, l + 3, 0.04, 0);
			join(l + 1, l + 2, 0.04, 0);
			if (row < cuts.length - 2) {
				join(l, l + 4, 0.01, 0);
				join(l + 1, l + 5, 0.01, 0);
			}
		}
		toss = { t0: now, done: 0, layer, g: layer.getContext('2d'), W, H, dpr, image, cuts, margin, width: base.width + margin * 2, points, links, grip: { x: points[1].x, y: points[1].y }, released: false, bounced: false, drops: [], splats: [], rand: seeded(5), emit: 0 };
	}

	// where the fist is: a tug down, a yank up, then a whirl that keeps getting faster
	function handAt(t) {
		const { W, H, grip } = toss;
		const R = Math.min(W, H) * 0.2;
		const cx = W * 0.5;
		const cy = H * 0.34;
		if (t < 0.12) return [grip.x + 6, grip.y + Math.sin(t / 0.12 * Math.PI / 2) * 22];
		if (t < 0.3) {
			const k = smooth((t - 0.12) / 0.18);
			return [lerp(grip.x + 6, cx, k), lerp(grip.y + 22, cy - R, k)];
		}
		const k = (t - 0.3) / (RELEASE - 0.3);
		const a = -Math.PI / 2 - TAU * 1.15 * Math.pow(k, 1.5);
		return [cx + Math.cos(a) * R, cy + Math.sin(a) * R];
	}

	// give the whole body one speed and a spin, keeping some of its own flailing
	function fling(vx, vy, spin, dt, keep) {
		const pts = toss.points;
		let cx = 0;
		let cy = 0;
		for (const p of pts) {
			cx += p.x / pts.length;
			cy += p.y / pts.length;
		}
		for (const p of pts) {
			const ox = (p.x - p.px) / dt;
			const oy = (p.y - p.py) / dt;
			p.px = p.x - (vx - (p.y - cy) * spin + ox * keep) * dt;
			p.py = p.y - (vy + (p.x - cx) * spin + oy * keep) * dt;
		}
	}

	function splash(x, y, n, speed, up) {
		const rand = toss.rand;
		for (let i = 0; i < n; i++) {
			const a = up ? -Math.PI * rand() : TAU * rand();
			const v = speed * (0.3 + rand());
			toss.drops.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: 3 + rand() * rand() * 11, red: rand() < 0.45 });
		}
	}

	function step(dt) {
		const t = toss.done + dt;
		toss.done = t;
		const { W, H, points, links } = toss;
		const held = t < RELEASE;
		if (!held && !toss.released) {
			toss.released = true;
			fling(W * 0.25, H * 1.45, 5.5, dt, 0.2);
			// Pacey's heading can start writing itself
			document.dispatchEvent(new CustomEvent('onecraft:released'));
		}
		const limp = clamp(t / 0.4, 0, 1);
		// wrenched off the page it crumples smaller, so the whole body can be seen flailing
		const size = lerp(1, 0.52, smooth(clamp((t - 0.08) / 0.42, 0, 1)));
		const late = Math.max(0, t - 1.5);
		for (const p of points) {
			const vx = (p.x - p.px) * 0.997;
			const vy = (p.y - p.py) * 0.997;
			p.px = p.x;
			p.py = p.y;
			// after a while the room itself throws out whatever is left
			p.x += vx + W * 14 * late * dt * dt;
			p.y += vy + (H * 2.2 - H * 16 * late) * dt * dt;
		}
		for (let n = 0; n < 8; n++) {
			if (held) {
				const [x, y] = handAt(t);
				points[1].x = x;
				points[1].y = y;
			}
			for (const l of links) {
				const a = points[l.a];
				const b = points[l.b];
				const dx = b.x - a.x;
				const dy = b.y - a.y;
				const len = Math.hypot(dx, dy) || 0.001;
				// the stretch allowed is hard; inside it the joint only leans back to shape
				const rest = l.rest * size;
				let want = l.limit ? clamp(len, rest * (1 - l.limit), rest * (1 + l.limit)) : len;
				want += (rest - want) * (l.limit ? l.stiff * 0.22 : l.stiff * (1 - limp * 0.85));
				const push = (len - want) / len / 2;
				a.x += dx * push;
				a.y += dy * push;
				b.x -= dx * push;
				b.y -= dy * push;
			}
		}
		if (!held && !toss.bounced) {
			let low = points[0];
			for (const p of points) if (p.y > low.y) low = p;
			if ((low.y >= H - 4 && t > RELEASE + 0.09) || t > RELEASE + 0.5) {
				toss.bounced = true;
				const x = clamp(low.x, W * 0.08, W * 0.92);
				// lift the whole body back onto the floor, so it keeps its shape
				const sunk = Math.max(0, low.y - (H - 4));
				for (const p of points) {
					p.y -= sunk;
					p.py -= sunk;
				}
				fling(W * 0.95, -H * 2.15, -8.5, dt, 0.15);
				toss.splats.push({ x, t });
				splash(x, H - 8, 40, H * 0.75, true);
			}
		}
		// ink shaken loose while it spins
		toss.emit += dt;
		if (toss.emit > 0.045 && t > 0.25 && t < 1.6) {
			toss.emit = 0;
			const p = points[Math.floor(toss.rand() * points.length)];
			splash(p.x, p.y, 2, Math.min(W, H) * 0.35, false);
		}
		for (const d of toss.drops) {
			d.vy += H * 2 * dt;
			d.x += d.vx * dt;
			d.y += d.vy * dt;
		}
	}

	// map one triangle of the picture onto one triangle of the flailing body
	function skin(g, img, s, d) {
		const [[x0, y0], [x1, y1], [x2, y2]] = s;
		const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
		if (!det) return;
		const solve = k => {
			const u = d[0][k];
			const v = d[1][k] - u;
			const w = d[2][k] - u;
			const a = (v * (y2 - y0) - w * (y1 - y0)) / det;
			const b = (w * (x1 - x0) - v * (x2 - x0)) / det;
			return [a, b, u - a * x0 - b * y0];
		};
		const [a, c, e] = solve(0);
		const [b, dd, f] = solve(1);
		const cx = (d[0][0] + d[1][0] + d[2][0]) / 3;
		const cy = (d[0][1] + d[1][1] + d[2][1]) / 3;
		g.save();
		g.beginPath();
		d.forEach(([x, y], i) => {
			// a hair outward, so no seam shows between the two halves
			const len = Math.hypot(x - cx, y - cy) || 1;
			g[i ? 'lineTo' : 'moveTo'](x + (x - cx) / len * 1.2, y + (y - cy) / len * 1.2);
		});
		g.closePath();
		g.clip();
		g.transform(a, b, c, dd, e, f);
		g.drawImage(img, 0, 0, toss.width, toss.cuts[toss.cuts.length - 1] + toss.margin);
		g.restore();
	}

	function drawToss() {
		const { g, W, H, dpr, points, cuts, margin, width, image, done } = toss;
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, W, H);
		const fade = 1 - ramp(done, 1.35, 1.7);
		// splats where it hit the floor
		for (const s of toss.splats) {
			const grow = Math.min(1, (done - s.t) / 0.09);
			const rand = seeded(21);
			const size = Math.min(W, H) * 0.09;
			const cream = new Path2D();
			const red = new Path2D();
			stamp(cream, s.x, H, size * 1.25 * grow, seeded(8), 19, 0.8);
			stamp(red, s.x, H, size * grow, seeded(8), 19, 0.8);
			for (let i = 0; i < 24; i++) {
				const a = -Math.PI * rand();
				const r = size * (1 + rand() * 2.4) * grow;
				const end = [s.x + Math.cos(a) * r, H + Math.sin(a) * r * 0.55];
				sliver(i % 2 ? red : cream, [s.x, H], end, 5 + rand() * 12);
				stamp(i % 2 ? red : cream, ...end, 3 + rand() * 7, rand, 8);
			}
			g.globalAlpha = fade;
			g.fillStyle = CREAM;
			g.fill(cream);
			g.fillStyle = RED;
			g.fill(red);
			g.globalAlpha = 1;
		}
		// speed lines trailing behind
		let cx = 0;
		let cy = 0;
		let vx = 0;
		let vy = 0;
		for (const p of points) {
			cx += p.x / points.length;
			cy += p.y / points.length;
			vx += (p.x - p.px) * 120 / points.length;
			vy += (p.y - p.py) * 120 / points.length;
		}
		const speed = Math.hypot(vx, vy);
		if (speed > H * 0.5 && done > 0.15) {
			const lines = new Path2D();
			const rand = seeded(13 + Math.floor(done * 20));
			const dx = vx / speed;
			const dy = vy / speed;
			for (let i = 0; i < 14; i++) {
				const off = (rand() - 0.5) * width;
				const back = width * (0.35 + rand() * 0.3);
				const from = [cx - dx * back - dy * off, cy - dy * back + dx * off];
				const long = Math.min(H * 0.45, speed * 0.12) * (0.5 + rand());
				sliver(lines, from, [from[0] - dx * long, from[1] - dy * long], 3 + rand() * 7);
			}
			g.fillStyle = CREAM;
			g.fill(lines);
		}
		const full = cuts[cuts.length - 1] + margin;
		for (let row = 0; row < cuts.length - 1; row++) {
			const [a, b, c, d] = [points[row * 2], points[row * 2 + 1], points[row * 2 + 2], points[row * 2 + 3]];
			const y0 = cuts[row] + margin;
			const y1 = Math.min(full, cuts[row + 1] + margin);
			skin(g, image, [[0, y0], [width, y0], [0, y1]], [[a.x, a.y], [b.x, b.y], [c.x, c.y]]);
			skin(g, image, [[width, y0], [width, y1], [0, y1]], [[b.x, b.y], [d.x, d.y], [c.x, c.y]]);
		}
		const cream = new Path2D();
		const red = new Path2D();
		const dab = seeded(2);
		for (const d of toss.drops) stamp(d.red ? red : cream, d.x, d.y, d.r * fade, dab, 8, 0.4);
		g.fillStyle = CREAM;
		g.fill(cream);
		g.fillStyle = RED;
		g.fill(red);
		// the fist's motion: a few hard strokes where it grips
		if (done < RELEASE) {
			const grab = points[1];
			const marks = new Path2D();
			for (let i = 0; i < 7; i++) {
				const a = i / 7 * TAU + done * 9;
				sliver(marks, [grab.x + Math.cos(a) * 24, grab.y + Math.sin(a) * 24], [grab.x + Math.cos(a) * 52, grab.y + Math.sin(a) * 52], 9);
			}
			g.fillStyle = CREAM;
			g.fill(marks);
		}
	}

	const gone = () => {
		const { points, W, H } = toss;
		const xs = points.map(p => p.x);
		const ys = points.map(p => p.y);
		return Math.max(...ys) < -10 || Math.min(...xs) > W + 10 || Math.max(...xs) < -10 || Math.min(...ys) > H + 10;
	};

	function endToss() {
		if (!toss) return;
		toss.layer.remove();
		toss = null;
	}

	// ---------- Why it exists ----------

	// each line is stamped on; leaving, each is struck out and the page drops them
	function showCard() {
		const gone = ramp(leave, 0.34, 0.54);
		reasons.forEach((line, i) => {
			const from = 0.05 + i * 0.7;
			const k = ramp(card, from, from + 0.22);
			put(line, chapter ? 0 : Math.min(1, k * 3) * (1 - gone), 'translateY(' + (gone * 34).toFixed(1) + 'px) scale(' + lerp(1.5, 1, k * k).toFixed(3) + ') rotate(' + ((i ? 1.5 : -2) - gone * 4).toFixed(2) + 'deg)');
			line.firstElementChild.style.setProperty('--oc-strike', (ramp(leave, i * 0.12, i * 0.12 + 0.2) * 100).toFixed(0) + '%');
		});
	}

	// standing in the page, both lines are simply there
	const clearCard = () => reasons.forEach(line => {
		line.style.opacity = line.style.transform = line.style.visibility = '';
		line.firstElementChild.style.setProperty('--oc-strike', '0%');
	});

	// ---------- The quiet life of a held picture ----------

	function drawHold(chapter, seconds) {
		if (chapter === 4 || !sword) return;
		const at = swordAt(played);
		const rand = seeded(501);
		ctx.save();
		ctx.beginPath();
		ctx.clip(shapes.inner);
		ctx.translate(at.x, at.y);
		ctx.rotate(at.a);
		ctx.scale(at.s, at.s);
		const ink = new Path2D();
		const light = new Path2D();
		if (chapter === 1) {
			// a wet shine running along the line, and one drop letting go
			const { stroke } = sword;
			const i = Math.floor((seconds * 0.22 % 1) * (stroke.length - 14));
			for (let j = 0; j < 12; j += 2) sliver(light, [stroke[i + j].x - 5, stroke[i + j].y - 6], [stroke[i + j + 2].x - 5, stroke[i + j + 2].y - 6], 9 - Math.abs(j - 5));
			const from = stroke[Math.floor(stroke.length * 0.47)];
			const t = seconds % 2.4 / 2.4;
			const fall = t < 0.5 ? t * 60 : 30 + Math.pow((t - 0.5) * 2, 2) * 190;
			const down = [Math.sin(view.angle), Math.cos(view.angle)];
			stamp(ink, from.x + down[0] * fall, from.y + down[1] * fall, 9 + Math.min(t, 0.5) * 12, seeded(502));
			if (t < 0.5) sliver(ink, [from.x, from.y], [from.x + down[0] * fall, from.y + down[1] * fall], 8);
		} else if (chapter === 2) {
			// the heat breathes, and the odd spark lifts off
			ctx.globalAlpha = 0.25 + 0.2 * Math.sin(seconds * 3.4);
			const glow = new Path2D();
			sliver(glow, [250, 55], [960, 6], 52);
			sliver(glow, [250, -55], [960, -6], 52);
			ctx.fillStyle = '#ffb02e';
			ctx.fill(glow);
			ctx.globalAlpha = 1;
			for (let i = 0; i < 7; i++) {
				const t = (seconds * (0.5 + rand() * 0.4) + rand()) % 1;
				const u = 300 + rand() * 620;
				const side = rand() < 0.5 ? -1 : 1;
				const x = u + t * 40;
				const y = side * (60 + t * 150);
				const r = (1 - t) * 13;
				stamp(ink, x, y, r + 5, seeded(i), 6);
				stamp(light, x, y, r, seeded(i), 6);
			}
			ctx.fillStyle = INK;
			ctx.fill(ink);
			ctx.fillStyle = GOLD;
			ctx.fill(light);
			ctx.restore();
			return;
		} else {
			// steam curling off the cooled blade
			for (let i = 0; i < 6; i++) {
				const t = (seconds * 0.28 + i / 6) % 1;
				const u = 330 + rand() * 600;
				const x = u + Math.sin(t * 6 + i) * 24;
				const y = -60 - t * 170;
				const r = 22 * Math.sin(Math.PI * t);
				if (r < 3) continue;
				stamp(ink, x, y, r + 6, seeded(i), 12, 0.08);
				stamp(light, x, y, r, seeded(i), 12, 0.08);
			}
		}
		ctx.fillStyle = INK;
		ctx.fill(ink);
		ctx.fillStyle = SHEET;
		ctx.fill(light);
		ctx.restore();
	}

	const sway = seconds => items.forEach((li, i) => {
		li.style.transform = 'rotate(' + ((i % 2 ? 2.5 : -2.5) + Math.sin(seconds * 2 + i * 1.3) * 2.2).toFixed(2) + 'deg)';
	});

	// ---------- Driving ----------

	let frame = 0;
	let dirty = true;
	let ready = false;
	let far = true;
	let mode = 'closed'; // closed, loading (and growing), open, leaving, thrown
	let first = true;
	let told = false; // has the page been told the window is gone
	let intro = 0; // seconds into the loader
	let chapter = 0;
	let card = 0; // seconds the reason has been on the page
	let leave = 0; // seconds into striking it out
	let played = 0; // how far through the comic, 0 to 1
	let hurry = 0; // comic per second while catching up with the scroll
	let openedAt = -1e9;
	let popFor = 1;
	let shaken = -1e9;
	let then = 0;
	let drawnAt = 0;
	let still = null; // the held comic, kept so that idling costs next to nothing
	let seenWidth = 0;
	let seenHeight = 0;

	function tell(thrown) {
		if (told === thrown) return;
		told = thrown;
		root.classList.toggle('oc-thrown', thrown);
		document.dispatchEvent(new CustomEvent(thrown ? 'onecraft:thrown' : 'onecraft:back'));
	}

	// where the cursor stands, after the line that builds this window
	function cursor() {
		const code = document.querySelector('.coding .code-stage');
		const x = code ? parseFloat(code.style.getPropertyValue('--caret-x')) : NaN;
		const y = code ? parseFloat(code.style.getPropertyValue('--caret-y')) : NaN;
		if (Number.isFinite(x) && Number.isFinite(y)) {
			// published in the code stage's own pixels, at the caret's foot
			const r = code.getBoundingClientRect();
			const at = [r.left + x, r.top + y - 10];
			if (at[1] > 0 && at[1] < globalThis.innerHeight) return at;
		}
		return [globalThis.innerWidth / 2, globalThis.innerHeight / 2];
	}

	const veil = alpha => {
		scrim.style.opacity = alpha.toFixed(3);
		scrim.style.pointerEvents = alpha > 0.8 ? 'auto' : 'none';
	};

	function hideLoader() {
		loader.style.visibility = 'hidden';
		win.style.setProperty('--oc-dark', '0');
		win.style.setProperty('--oc-seen', 'hidden');
	}

	// one object all the way: the panel at the cursor, in the middle, then grown into the window
	let shown = -1;
	function showIntro(t) {
		let value = t >= STEPS[STEPS.length - 1][0] ? 100 : 0;
		for (let i = 1; i < STEPS.length; i++) {
			const [a, from] = STEPS[i - 1];
			const [b, to] = STEPS[i];
			if (t >= a && t < b) value = Math.floor(lerp(from, to, (t - a) / (b - a)));
		}
		if (value !== shown) {
			shown = value;
			percent.textContent = value + '%';
			blocks.forEach((block, i) => block.classList.toggle('is-on', value >= (i + 1) / blocks.length * 100));
		}
		done.style.visibility = value === 100 ? '' : 'hidden';

		const grow = smooth(ramp(t, GROW_AT, FULL));
		const out = ramp(t, 0, SPRUNG);
		const spring = 1 + 2.4 * Math.pow(out - 1, 3) + 1.4 * Math.pow(out - 1, 2);
		const lw = loader.offsetWidth || 1;
		const lh = loader.offsetHeight || 1;
		const ww = win.offsetWidth || 1;
		const wh = win.offsetHeight || 1;
		const from = cursor();
		const r = stage.getBoundingClientRect();
		let dx = (from[0] - (r.left + stage.clientWidth / 2)) * (1 - out * out * (3 - 2 * out));
		const dy = (from[1] - (r.top + stage.clientHeight / 2)) * (1 - out * out * (3 - 2 * out));
		const size = Math.max(0.08, spring);
		const sx = grow ? lerp(1, ww / lw, grow) : size;
		const sy = grow ? lerp(1, wh / lh, grow) : size;
		// never past the side of a narrow screen on its way
		const room = Math.max(0, (stage.clientWidth - lw * size) / 2 - 4);
		dx = clamp(dx, -room, room);
		// the words go before the box stretches
		loader.style.setProperty('--oc-words', (1 - ramp(t, GROW_AT - 0.14, GROW_AT + 0.04)).toFixed(3));
		const solid = t > 0 ? Math.min(1, t * 10) * (1 - ramp(grow, 0, 0.35)) : 0;
		loader.style.opacity = solid.toFixed(3);
		loader.style.visibility = solid > 0.005 ? 'visible' : 'hidden';
		loader.style.transform = 'translate(-50%, -50%) translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px) scale(' + sx.toFixed(3) + ',' + sy.toFixed(3) + ')';
		win.style.visibility = grow > 0 ? 'visible' : 'hidden';
		win.style.transform = grow < 1 ? 'scale(' + lerp(lw / ww, 1, grow).toFixed(4) + ',' + lerp(lh / wh, 1, grow).toFixed(4) + ')' : 'none';
		win.style.setProperty('--oc-dark', (1 - ramp(grow, 0.25, 0.95)).toFixed(3));
		win.style.setProperty('--oc-seen', grow < 1 && grow > 0 ? 'inherit' : 'hidden');
		return ramp(t, 0, SPRUNG);
	}

	// the open window: still, shaking from the slash, or popping back after a throw
	function showWindow(now) {
		win.style.visibility = 'visible';
		const t = clamp((now - openedAt) / popFor, 0, 1);
		let transform = 'none';
		if (t < 1) {
			const back = 1 + 2.9 * Math.pow(t - 1, 3) + 1.9 * Math.pow(t - 1, 2);
			transform = 'scale(' + Math.max(0.001, back).toFixed(3) + ') rotate(' + (-7 * (1 - back)).toFixed(2) + 'deg)';
		} else if (now - shaken < 450) {
			const q = (now - shaken) / 1000;
			const amp = 16 * Math.exp(-q * 9);
			transform = 'translate(' + (Math.sin(q * 70) * amp).toFixed(1) + 'px,' + (Math.cos(q * 53) * amp * 0.6).toFixed(1) + 'px) rotate(' + (Math.sin(q * 41) * amp * 0.08).toFixed(2) + 'deg)';
		}
		win.style.transform = transform;
		return t;
	}

	function release() {
		canvas.width = canvas.height = 1;
		paper = frameArt = solids = still = null;
		blows = [];
		dirty = true;
		far = true;
	}

	function paint(p, now) {
		if (view.live) paintWordsLive(p);
		paintCanvas(p, now);
	}

	function open() {
		mode = 'open';
		intro = FULL;
		hideLoader();
		dirty = true;
	}

	// open at once, with the comic already where this scroll has it
	function arrive(q) {
		open();
		chapter = reached(q);
		card = CARD_FULL + 0.25;
		leave = chapter ? LEAVE : 0;
		played = chapter ? ENDS[chapter - 1] : 0;
		openedAt = -1e9;
	}

	function close() {
		mode = 'closed';
		intro = 0;
		chapter = 0;
		card = 0;
		leave = 0;
		played = 0;
		hurry = 0;
		blows = [];
		shaken = -1e9;
		dirty = true;
		stage.style.transform = '';
		hideLoader();
	}

	// the chapter the scroll has reached
	const reached = q => clamp(Math.floor((q * LENGTH - LOADING - CHAPTER) / CHAPTER) + 1, 0, 4);

	// run the comic towards the chapter the scroll asks for; no picture is skipped
	function advance(want, dt) {
		if (!chapter) {
			// the reason is read first, however fast the scroll, then struck out before any line is drawn
			card = Math.min(CARD_FULL + 0.25, card + dt * (want ? 5 : 1));
			if (!want) leave = Math.max(0, leave - dt);
			else if (card >= CARD_FULL) leave = Math.min(LEAVE, leave + dt * (want > 1 ? 2 : 1));
			if (leave >= LEAVE) chapter = 1;
			return;
		}
		if (want < chapter) {
			// back to the reason: the strike runs backwards
			card = CARD_FULL + 0.25;
			leave = want ? LEAVE : LEAVE - 0.01;
			chapter = want;
			played = ENDS[chapter];
			hurry = 0;
			blows = [];
			shaken = -1e9;
			return;
		}
		if (want > chapter && played >= ENDS[chapter]) {
			chapter++;
			hurry = 0;
		}
		const end = ENDS[chapter];
		if (want > chapter) {
			// behind the reader: what is left of this film takes a quarter of a second
			if (!hurry) hurry = (end - played) / 0.25;
		} else hurry = 0;
		const rate = Math.max(hurry, (end - ENDS[chapter - 1]) / SECONDS[chapter]);
		played = Math.min(end, played + rate * dt);
	}

	function startThrow(now) {
		// it leaves finished, whatever the reader skipped
		played = 1;
		chapter = 4;
		blows = [];
		intro = FULL;
		stage.style.transform = '';
		hideLoader();
		showCard();
		win.style.transform = 'none';
		paint(1, now);
		win.style.visibility = 'visible';
		seenWidth = globalThis.innerWidth;
		seenHeight = globalThis.innerHeight;
		buildToss(now);
		drawToss();
		win.style.visibility = 'hidden';
		mode = 'thrown';
	}

	function update(now) {
		frame = 0;
		if (!ready) return;
		const rect = section.getBoundingClientRect();
		const vh = globalThis.innerHeight;
		const isLive = root.classList.contains('is-scrub');
		const dt = clamp((now - then) / 1000, 0, 0.05);
		then = now;

		if (!isLive) {
			endToss();
			tell(false);
			hideLoader();
			if (view.live || dirty) {
				dirty = true;
				if (rect.top > 3 * vh) return;
				if (!layout()) return;
				clearWords();
				clearCard();
				win.style.visibility = win.style.transform = stage.style.transform = '';
				veil(0);
				scrim.style.opacity = '';
				paint(1, now);
				dirty = false;
			}
			return;
		}

		const height = stage.clientHeight;
		const q = rect.height > height ? clamp(-rect.top / (rect.height - height), 0, 1) : 0;
		const inside = rect.top <= 1;
		const fresh = first;
		first = false;
		const distant = rect.bottom < -2 * vh || rect.top > 3 * vh;

		// where the window should be
		if (mode === 'thrown' && (!inside || q < THROW_AT)) {
			endToss();
			tell(false);
			if (inside) {
				open();
				openedAt = now;
				popFor = 350;
				played = 1;
				chapter = 4;
				showCard();
			} else close();
		} else if ((mode === 'open' || mode === 'loading') && !inside) mode = 'leaving';
		else if (mode === 'leaving' && inside) mode = 'loading';
		if (mode === 'closed' && inside && q < THROW_AT) {
			// on load part way down it is simply there; otherwise the build is run first
			if (fresh && q >= LOADED_AT) arrive(q);
			else {
				mode = 'loading';
				intro = 0;
			}
		}

		if (distant) {
			if (inside && q >= THROW_AT) {
				endToss();
				mode = 'thrown';
				tell(true);
			} else if (mode === 'leaving') close();
			win.style.visibility = 'hidden';
			loader.style.visibility = 'hidden';
			veil(0);
			if (!far) release();
			return;
		}
		far = false;
		const wasDirty = dirty;
		if (dirty) {
			if (!layout()) return;
		}

		if (inside && q >= THROW_AT && mode !== 'thrown') {
			// a reader already well past gets no show; a fast one still sees it
			if (rect.bottom > -vh * 0.5 && !fresh) {
				startThrow(now);
			} else {
				mode = 'thrown';
				hideLoader();
				tell(true);
			}
		}

		if (mode === 'closed') {
			win.style.visibility = 'hidden';
			loader.style.visibility = 'hidden';
			veil(0);
			if (wasDirty) paint(0, now);
			showCard();
			dirty = false;
			return;
		}

		if (mode === 'loading' || mode === 'leaving') {
			if (wasDirty) paint(played, now);
			dirty = false;
			if (mode === 'leaving') {
				intro = Math.max(0, Math.min(intro, FULL) - dt * 4.5);
				// kept in view while it goes back into the cursor
				stage.style.transform = 'translateY(' + -Math.max(0, rect.top).toFixed(1) + 'px)';
			} else {
				stage.style.transform = '';
				// its own clock, hurried (not skipped) by a fast scroll
				const scrolled = clamp(q / LOADED_AT, 0, 1) * FULL;
				intro = Math.min(FULL, Math.max(intro + dt, Math.min(scrolled, intro + dt * 7)));
			}
			showCard();
			veil(0.55 * showIntro(intro));
			if (mode === 'leaving' && intro <= 0) {
				close();
				win.style.visibility = 'hidden';
			} else {
				if (mode === 'loading' && intro >= FULL) {
					open();
					openedAt = -1e9;
				}
				ask();
			}
			return;
		}

		if (mode === 'thrown') {
			win.style.visibility = 'hidden';
			loader.style.visibility = 'hidden';
			if (toss) {
				// the flight is played slower than the wind-up, so the eye can follow it
				const real = Math.min((now - toss.t0) / 1000, 3.4);
				const t = real < RELEASE ? real : RELEASE + (real - RELEASE) * 0.72;
				for (let n = 0; toss.done < t && n < 90; n++) step(1 / 120);
				if (toss.released) tell(true);
				if (toss.done >= 2.6 || (toss.done > 1.7 && gone())) endToss();
				else drawToss();
			}
			if (!toss) tell(true);
			// the dimmed code page lifts as the window leaves the hand
			veil(toss ? 1 - ramp(toss.done, RELEASE, RELEASE + 0.26) : 0);
			dirty = false;
			if (toss) ask();
			return;
		}

		// open
		stage.style.transform = '';
		const before = played;
		advance(reached(q), dt);
		BLOWS.forEach((b, i) => {
			if (before < b && played >= b) blows.push({ i, t0: now });
		});
		if (before < 0.94 && played >= 0.94) shaken = now;
		const struck = blows.length;
		blows = blows.filter(b => now - b.t0 < 900 && played >= BLOWS[b.i]);
		const pop = showWindow(now);
		showCard();
		veil(lerp(0.55, 1, ramp(q * LENGTH, 110, 205)));
		const held = chapter > 0 && played >= ENDS[chapter];
		const onScreen = rect.bottom > 0;
		// (`struck` gives one more picture after the last blow has faded, to clear it)
		if (wasDirty || played !== before || struck) {
			paint(played, now);
			still = null;
		} else if (held && onScreen && now - drawnAt > 30) {
			// a held picture only needs half the frames
			if (chapter === 4) sway(now / 1000);
			else {
				if (!still) {
					still = surface(canvas.width, canvas.height);
					still.getContext('2d').drawImage(canvas, 0, 0);
				}
				ctx.save();
				ctx.setTransform(1, 0, 0, 1, 0, 0);
				ctx.clearRect(0, 0, canvas.width, canvas.height);
				ctx.drawImage(still, 0, 0);
				ctx.restore();
				drawHold(chapter, now / 1000);
			}
			drawnAt = now;
		}
		dirty = false;
		const waiting = !chapter && card >= CARD_FULL + 0.25 && !leave && reached(q) === 0;
		if ((onScreen && !waiting) || (chapter > 0 && !held) || blows.length || pop < 1) ask();
	}

	function ask() {
		if (!frame) frame = requestAnimationFrame(update);
	}
	const redo = () => {
		dirty = true;
		// a resized screen cannot finish the old flight; a phone's toolbar sliding is not one
		if (toss && (globalThis.innerWidth !== seenWidth || Math.abs(globalThis.innerHeight - seenHeight) > 160)) {
			endToss();
			tell(true);
		}
		ask();
	};

	// keyboard users: bring the focused link into an open window. Only right after the Tab key,
	// never for a click or a link already in view: the page must not move by itself
	let tabbed = -Infinity;
	addEventListener('keydown', event => {
		if (event.key === 'Tab') tabbed = performance.now();
	}, true);
	link.addEventListener('focusin', () => {
		if (!root.classList.contains('is-scrub') || performance.now() - tabbed > 300 || !link.matches(':focus-visible')) return;
		const top = section.getBoundingClientRect().top;
		const box = link.getBoundingClientRect();
		const inView = box.top >= 0 && box.bottom <= globalThis.innerHeight;
		if (mode === 'open' && win.style.visibility === 'visible' && inView) return;
		const q = LOADED_AT + 0.01;
		homeScroll.to(top + scrollY + q * (section.offsetHeight - stage.clientHeight));
		if (mode === 'thrown') {
			endToss();
			tell(false);
		}
		arrive(q);
		cancelAnimationFrame(frame);
		update(performance.now());
	});

	function start(data) {
		buildSword(data.shapes.sword);
		buildWeapons(data.shapes);
		ready = true;
		section.classList.add('is-drawn');
		addEventListener('scroll', ask, { passive: true });
		addEventListener('resize', redo);
		if (globalThis.ResizeObserver) new ResizeObserver(() => {
			if (panel.clientWidth !== view.W || panel.clientHeight !== view.H) {
				dirty = true;
				ask();
			}
		}).observe(panel);
		if (document.fonts) Promise.all([document.fonts.load('40px Bangers'), document.fonts.ready]).then(() => {
			dirty = true;
			ask();
		});
		redo();
	}

	const kit = globalThis.Draft;
	const load = kit && kit.loadJson ? kit.loadJson : url => fetch(url).then(r => r.json());
	load('/resources/home/specimens.json').then(start).catch(error => {
		// no show: stand the window in the page and let what follows appear
		section.classList.remove('oc-live', 'is-drawn');
		root.classList.add('oc-thrown');
		document.dispatchEvent(new CustomEvent('onecraft:thrown'));
		console.error(error);
	});
})();
