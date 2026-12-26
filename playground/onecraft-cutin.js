// The relic ultimate's cut-in: a Persona-style torn black strip slams across
// the screen with the striker's eyes in it, the skill's name shouted above in
// a big inked comic word over a burst of speed lines. A move may name its own
// style instead (see STYLES at the end). Styles: onecraft-cutin.css.

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// A ragged edge: points along a horizontal edge, wobbling by up to `amp` %.
function tear(amp, top) {
	const pts = [];
	for (let x = 0; x <= 100; x += 3 + Math.random() * 4) {
		const j = Math.random() * amp;
		pts.push(`${Math.min(x, 100).toFixed(1)}% ${(top ? j : 100 - j).toFixed(1)}%`);
	}
	pts.push(top ? '100% 0%' : '100% 100%');
	return top ? pts : pts.reverse();
}
const strip = (amp) => `polygon(${[...tear(amp, true), ...tear(amp, false)].join(', ')})`;

// A censor mosaic standing in for a hidden word: a canvas of ink-gridded
// random blocks, as long as the word. The real text never reaches the DOM or
// the pixels (only its length is used). Call .shuffle() to re-roll the blocks.
// Replaced by the heavy-blur maskedWord below; kept, unused.
export function maskedMosaic(name, colour = '#ffd36a') {
	const len = Math.max(4, Math.min(14, String(name).length));
	const cols = len * 2, rows = 4, PX = 10;
	const cv = document.createElement('canvas');
	cv.width = cols * PX; cv.height = rows * PX;
	cv.className = 'masked-mosaic';
	cv.style.width = `${(len * 0.62).toFixed(2)}em`;
	cv.setAttribute('aria-hidden', 'true');
	const g = cv.getContext('2d');
	const tones = ['#1b140f', '#1b140f', '#3a322b', colour, colour, '#fffaf0'];
	cv.shuffle = () => {
		for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
			g.fillStyle = tones[Math.floor(Math.random() * tones.length)];
			g.fillRect(c * PX, r * PX, PX, PX);
			g.strokeStyle = '#1b140f'; g.lineWidth = 2;
			g.strokeRect(c * PX + 1, r * PX + 1, PX - 2, PX - 2);
		}
		g.strokeStyle = '#1b140f'; g.lineWidth = 6;
		g.strokeRect(3, 3, cv.width - 6, cv.height - 6);
	};
	cv.shuffle();
	return cv;
}

// Which blur treatment hides a cloaked skill name (see onecraft-blur-preview.html):
// 1 plain heavy blur, 2 blur + ink smear streaks, 3 blur + jitter shimmer,
// 4 double-exposure ghost blur, 5 blur behind ink scribble bars.
export const BLUR_VARIANT = 3;

// A hidden word: the real word, blurred past reading (CSS filter; the styled
// word inherits the caller's comic font, colour and ink stroke). Returns an
// element: aria-hidden and unselectable. `variant` overrides BLUR_VARIANT.
export function maskedWord(name, colour = '#ffd36a', variant = BLUR_VARIANT) {
	const text = String(name).toUpperCase();
	const el = document.createElement('span');
	el.className = `masked-word mw-v${variant}`;
	el.setAttribute('aria-hidden', 'true');
	el.style.setProperty('--mw-colour', colour);
	const add = (cls, txt) => { const s = document.createElement('span'); s.className = cls; if (txt) s.textContent = txt; el.append(s); return s; };
	if (variant === 4) add('mw-text mw-ghost', text);
	add('mw-text', text);
	if (variant === 2) for (let i = 0; i < 4; i++) add(`mw-smear mw-smear-${i}`);
	if (variant === 5) for (let i = 0; i < 3; i++) add(`mw-bar mw-bar-${i}`);
	return el;
}

// Plays the cut-in inside root. eyes: a canvas, an image or a data URL (may be
// null: the strip then shows the name only). name: the skill's shout.
// colour: the accent (the relic's glow). masked: show the name as a censor
// mosaic instead (a cloaked relic's skill stays secret). style: a key of STYLES
// (never when masked). Resolves when it has cleared away.
export function playCutIn({ root, eyes = null, name = '', colour = '#ffd36a', masked = false, style } = {}) {
	if (!root) return Promise.resolve();
	if (!masked && Object.hasOwn(STYLES, style)) return STYLES[style]({ root, eyes, name });
	const el = document.createElement('div');
	el.className = 'cutin';
	el.style.setProperty('--cutin-colour', colour);
	el.setAttribute('aria-hidden', 'true');
	const rays = document.createElement('div');
	rays.className = 'cutin-rays';
	const band = document.createElement('div');
	band.className = 'cutin-band';
	const paper = document.createElement('div');
	paper.className = 'cutin-paper';
	paper.style.clipPath = strip(9);
	const ink = document.createElement('div');
	ink.className = 'cutin-ink';
	ink.style.clipPath = strip(6);
	const view = document.createElement('div');
	view.className = 'cutin-eyes';
	if (eyes instanceof Node) { eyes.classList.add('cutin-eyes-img'); view.append(eyes); }
	else if (typeof eyes === 'string' && eyes) { const img = new Image(); img.src = eyes; img.className = 'cutin-eyes-img'; view.append(img); }
	ink.append(view);
	const word = document.createElement('div');
	word.className = 'cutin-word';
	let shuffle = null;
	if (masked) {
		word.append(maskedWord(name, colour));
	} else word.textContent = String(name).toUpperCase();
	band.append(paper, ink);
	el.append(rays, band, word);
	root.append(el);

	const done = (resolve) => { clearInterval(shuffle); el.remove(); resolve(); };
	if (reduced()) {
		// No slamming: a short fade in and out.
		return new Promise((resolve) => {
			const a = el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 1000, easing: 'linear' });
			a.onfinish = () => done(resolve);
			a.oncancel = () => done(resolve);
		});
	}
	// In 0.15 s, hold 1.4 s drifting (long enough to read the eyes), out 0.2 s.
	const IN = 150, HOLD = 1400, OUT = 200, total = IN + HOLD + OUT;
	const at = (ms) => ms / total;
	const tilt = -7;
	const slide = (from, mid, to) => [
		{ transform: `translateX(${from}%) rotate(${tilt}deg)`, opacity: 1, offset: 0, easing: 'cubic-bezier(.1,.9,.2,1)' },
		{ transform: `translateX(0%) rotate(${tilt}deg)`, offset: at(IN) },
		{ transform: `translateX(${mid}%) rotate(${tilt}deg)`, offset: at(IN + HOLD) },
		{ transform: `translateX(${to}%) rotate(${tilt}deg)`, opacity: 1, offset: 1 },
	];
	const opts = { duration: total, fill: 'both' };
	const anims = [
		band.animate(slide(-120, 3, 120), opts),
		// The word comes in a hair later, from the other side, and stamps.
		word.animate([
			{ transform: 'translate(120%, 0) rotate(-9deg) scale(1.6)', opacity: 0, offset: 0 },
			{ transform: 'translate(0, 0) rotate(-9deg) scale(1.15)', opacity: 1, offset: at(IN + 60), easing: 'ease-out' },
			{ transform: 'translate(-2%, 0) rotate(-9deg) scale(1)', opacity: 1, offset: at(IN + 140) },
			{ transform: 'translate(-6%, 0) rotate(-9deg) scale(1.04)', opacity: 1, offset: at(IN + HOLD) },
			{ transform: 'translate(-130%, 0) rotate(-9deg) scale(1.04)', opacity: 1, offset: 1 },
		], opts),
		rays.animate([{ opacity: 0, transform: 'scale(0.6) rotate(0deg)' }, { opacity: 1, transform: 'scale(1) rotate(2deg)', offset: at(IN) }, { opacity: 1, transform: 'scale(1.08) rotate(6deg)', offset: at(IN + HOLD) }, { opacity: 0, transform: 'scale(1.2) rotate(8deg)' }], opts),
		// The eyes drift against the strip's slide, a slow push in.
		view.animate([{ transform: 'scale(1.0) translateX(0)' }, { transform: 'scale(1.1) translateX(-2%)' }], { duration: total, fill: 'both' }),
		// A white flash as it slams.
		el.animate([{ backgroundColor: 'rgb(255 255 255 / 0.55)', offset: 0 }, { backgroundColor: 'rgb(255 255 255 / 0)', offset: at(IN + 60) }, { backgroundColor: 'rgb(255 255 255 / 0)' }], { duration: total, fill: 'both' }),
	];
	return new Promise((resolve) => {
		const stop = () => done(resolve);
		anims[0].onfinish = stop;
		anims[0].oncancel = stop;
	});
}

// ------------------------------------------------ the stained-glass cut-in ---

// The window in unit coordinates (diameter 1, centre 0,0, y down): a list of
// { pts, c, fill, kind } panes, curved edges sampled as points. Neighbours use
// the very same points on a shared edge, so there are no gaps or overlaps.
export function glassPanes() {
	const R = 0.5, IN = 0.4, BAND = 0.21, TAU = Math.PI * 2, deg = Math.PI / 180;
	const corner = Math.asin(BAND / IN); // where the face band meets the ring
	const fanAngles = (from) => Array.from({ length: 8 }, (_, k) => from + (k * (Math.PI - 2 * corner)) / 7);
	const fans = [{ y: -BAND, angles: fanAngles(Math.PI + corner) }, { y: BAND, angles: fanAngles(corner) }];
	const onCircle = (r, a) => [r * Math.cos(a), r * Math.sin(a)];
	const leftSplit = Math.PI + Math.asin(0.03 / IN);
	// Every angle any pane needs, plus a fine grid: one shared sampling for all arcs.
	const marks = [...fans[0].angles, ...fans[1].angles, leftSplit];
	for (let k = 0; k < 24; k++) marks.push(k * 15 * deg);
	for (let k = 0; k < 144; k++) marks.push(k * 2.5 * deg);
	const grid = [...new Set(marks.map((a) => Math.round((((a % TAU) + TAU) % TAU) * 1e9) / 1e9))].sort((a, b) => a - b);
	// Points along radius r from a0 to a1 (either direction).
	const arc = (r, a0, a1) => {
		const lo = Math.min(a0, a1), hi = Math.max(a0, a1), mid = [];
		for (const turn of [-TAU, 0, TAU]) for (const g of grid) if (g + turn > lo + 1e-6 && g + turn < hi - 1e-6) mid.push(g + turn);
		mid.sort((a, b) => (a0 < a1 ? a - b : b - a));
		return [a0, ...mid, a1].map((a) => onCircle(r, a));
	};
	const panes = [];
	const add = (pts, fill, kind) => {
		let area = 0, x = 0, y = 0;
		pts.forEach(([ax, ay], i) => {
			const [bx, by] = pts[(i + 1) % pts.length], w = ax * by - bx * ay;
			area += w; x += (ax + bx) * w; y += (ay + by) * w;
		});
		if (area < 0) pts.reverse(); // all wound the same way
		panes.push({ pts, c: [x / (3 * area), y / (3 * area)], fill, kind });
	};
	// The outer ring.
	const ring = ['#1F3F8F', '#E9B949', '#4F9BE0', '#E9B949'];
	for (let k = 0; k < 24; k++) {
		const a0 = k * 15 * deg, a1 = (k + 1) * 15 * deg;
		add([...arc(R, a0, a1), ...arc(IN, a1, a0)], ring[k % 4], 'ring');
	}
	// The fans above and below the face: 7 wedges each, split across in two rows.
	const tones = ['#1F3F8F', '#5B3E99', '#D4577A', '#4F9BE0', '#E9B949', '#2E8C8C', '#5B3E99'];
	fans.forEach(({ y, angles }, f) => {
		const rays = angles.map((a) => {
			const near = Math.min(IN, y / Math.sin(a));
			return { a, near: onCircle(near, a), mid: onCircle((near + IN) / 2, a) };
		});
		for (let i = 0; i < 7; i++) {
			const p = rays[i], q = rays[i + 1];
			add([p.near, q.near, q.mid, p.mid], tones[(i + f * 3) % 7], 'fan');
			add([p.mid, q.mid, ...arc(IN, q.a, p.a)], tones[(i + f * 3 + 3) % 7], 'fan');
		}
	});
	// The face band: lead lines that keep clear of both eyes (at x = ±0.19, y = 0).
	// Points on the band's top or bottom edge from xa to xb, with the fans' own.
	const chord = (y, xa, xb) => {
		const xs = fans[y < 0 ? 0 : 1].angles.map((a) => y / Math.tan(a))
			.filter((x) => x > Math.min(xa, xb) + 1e-6 && x < Math.max(xa, xb) - 1e-6)
			.sort((a, b) => (xa < xb ? a - b : b - a));
		return [xa, ...xs, xb].map((x) => [x, y]);
	};
	const T = -BAND, B = BAND, edge = IN * Math.cos(corner);
	const n1 = [-0.315, -0.12], n2 = [-0.32, 0.02], n3 = [-0.3, 0.13];
	const m1 = [-0.01, -0.115], m2 = [0.015, 0.12];
	const r1 = [0.305, -0.115], r2 = [0.32, 0.125];
	const brow = [-0.17, -0.14], jaw = [-0.17, 0.15], browR = [0.17, -0.135], jawR = [0.16, 0.145];
	const tints = ['rgba(79,155,224,0.18)', 'rgba(233,185,73,0.18)', 'rgba(212,87,122,0.18)', 'rgba(91,62,153,0.18)'];
	const face = (tint, pts) => add(pts, tints[tint], 'face');
	// Left edge, two panes.
	face(0, [...chord(T, -edge, -0.3), n1, n2, ...arc(IN, leftSplit, Math.PI + corner)]);
	face(2, [n2, n3, ...chord(B, -0.315, -edge), ...arc(IN, Math.PI - corner, leftSplit)]);
	// Over the eyes: brow, eye and cheek on each side.
	face(1, [...chord(T, -0.3, 0.02), m1, brow, n1]);
	face(3, [n1, brow, m1, m2, jaw, n3, n2]);
	face(0, [n3, jaw, m2, ...chord(B, -0.02, -0.315)]);
	face(2, [...chord(T, 0.02, 0.315), r1, browR, m1]);
	face(0, [m1, browR, r1, r2, jawR, m2]);
	face(1, [m2, jawR, r2, ...chord(B, 0.3, -0.02)]);
	// Right edge, one pane.
	face(3, [...chord(T, 0.315, edge), ...arc(IN, -corner, corner), ...chord(B, edge, 0.3), r2, r1]);
	return panes;
}

const INK = '#1b140f';
const trace = (pts, grow = 1) => {
	const p = new Path2D();
	pts.forEach(([x, y], i) => {
		const k = Math.hypot(x, y) > 0.499 ? grow : 1; // lets a flying pane carry its bit of rim
		p[i ? 'lineTo' : 'moveTo'](x * k, y * k);
	});
	p.closePath();
	return p;
};
function star(g, x, y, r, turn) {
	g.beginPath();
	for (let i = 0; i < 10; i++) {
		const a = turn + (i * Math.PI) / 5, d = i % 2 ? r * 0.45 : r;
		g.lineTo(x + d * Math.cos(a), y + d * Math.sin(a));
	}
	g.closePath();
}
// The lighter diagonal streak and darker edge that make a pane look cut.
function bevel(g, pane, path, light) {
	const sums = pane.pts.map(([x, y]) => x + y);
	const lo = Math.min(...sums), span = Math.max(...sums) - lo;
	const at = lo + span * 0.25, half = span * 0.06;
	g.save();
	g.clip(path);
	g.fillStyle = `rgba(255,255,255,${light})`;
	g.beginPath();
	g.moveTo(at - half + 0.6, -0.6); g.lineTo(at + half + 0.6, -0.6);
	g.lineTo(at + half - 0.6, 0.6); g.lineTo(at - half - 0.6, 0.6);
	g.fill();
	g.strokeStyle = 'rgba(0,0,0,0.2)'; g.lineWidth = 0.028;
	g.stroke(path);
	g.restore();
}
// Draws the finished window onto art (square, 1.04 diameters wide).
function paintWindow(art, panes, eyes) {
	const g = art.getContext('2d'), D = art.width / 1.04;
	g.setTransform(1, 0, 0, 1, 0, 0);
	g.clearRect(0, 0, art.width, art.height);
	g.setTransform(D, 0, 0, D, art.width / 2, art.height / 2);
	g.lineJoin = 'round';
	const paths = panes.map((p) => trace(p.pts));
	const faces = new Path2D();
	panes.forEach((p, i) => {
		if (p.kind === 'face') return faces.addPath(paths[i]);
		g.fillStyle = p.fill; g.fill(paths[i]);
		bevel(g, p, paths[i], 0.22);
		if (p.fill === '#E9B949' && p.kind === 'ring') {
			g.fillStyle = '#FFF3CF';
			star(g, p.c[0], p.c[1], 0.028, Math.atan2(p.c[1], p.c[0]));
			g.fill();
		}
	});
	g.save();
	g.clip(faces);
	const sunset = g.createLinearGradient(0, -0.21, 0, 0.21);
	sunset.addColorStop(0, '#F4A259'); sunset.addColorStop(1, '#6B4C9A');
	g.fillStyle = sunset;
	g.fillRect(-0.5, -0.25, 1, 0.5);
	const ready = eyes && (eyes.naturalWidth ?? eyes.width) > 0 && eyes.complete !== false;
	if (ready) {
		// A little taller than the band, the eye line (55% down) on the centre.
		const h = 0.47, w = h * ((eyes.naturalWidth || eyes.width) / (eyes.naturalHeight || eyes.height));
		g.drawImage(eyes, -w / 2, -h * 0.55, w, h);
	}
	g.restore();
	panes.forEach((p, i) => {
		if (p.kind !== 'face') return;
		g.fillStyle = p.fill; g.fill(paths[i]);
		bevel(g, p, paths[i], 0.14);
	});
	g.strokeStyle = INK; g.lineWidth = 0.012;
	for (const path of paths) g.stroke(path);
	const rim = (r, width, colour) => {
		g.strokeStyle = colour; g.lineWidth = width;
		g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke();
	};
	rim(0.5, 0.022, INK);
	rim(0.486, 0.006, '#E9B949');
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeBack = (p) => 1 + 2.2 * (p - 1) ** 3 + 1.2 * (p - 1) ** 2; // ease-out, a tiny overshoot
const rand = (n) => (Math.sin(n * 127.1 + 311.7) * 43758.5453 % 1 + 1) % 1; // repeatable

// Night backdrop, one soft beam on the window, and drifting motes.
function paintNight(g, W, H, cy, D, dpr, t, alpha) {
	if (alpha <= 0) return;
	g.save();
	g.globalAlpha = alpha * 0.92;
	const night = g.createRadialGradient(W / 2, cy, 0, W / 2, cy, Math.hypot(W, H) * 0.6);
	night.addColorStop(0, '#16264F'); night.addColorStop(1, '#070B1C');
	g.fillStyle = night;
	g.fillRect(0, 0, W, H);
	g.globalAlpha = alpha;
	const beam = g.createLinearGradient(0, 0, 0, cy + D / 2);
	beam.addColorStop(0, 'rgba(220,235,255,0.22)'); beam.addColorStop(1, 'rgba(220,235,255,0)');
	g.fillStyle = beam;
	g.beginPath();
	g.moveTo(W / 2 - D * 0.14, 0); g.lineTo(W / 2 + D * 0.14, 0);
	g.lineTo(W / 2 + D * 0.62, cy + D / 2); g.lineTo(W / 2 - D * 0.62, cy + D / 2);
	g.fill();
	g.strokeStyle = INK; g.lineWidth = dpr;
	for (let i = 0; i < 24; i++) {
		const x = rand(i) * W + Math.sin(t / 500 + i) * 6 * dpr;
		const y = (((rand(i + 40) * H - (t / 1000) * (18 + 30 * rand(i + 80)) * dpr) % H) + H) % H;
		const r = (2 + 3 * rand(i + 120)) * dpr;
		g.fillStyle = i % 2 ? '#FFF3CF' : '#BFE4FF';
		g.beginPath();
		if (i % 3) g.arc(x, y, r * 0.6, 0, Math.PI * 2);
		else for (let k = 0; k < 8; k++) {
			const a = (k * Math.PI) / 4, d = k % 2 ? r * 0.4 : r * 1.6;
			g.lineTo(x + d * Math.cos(a), y + d * Math.sin(a));
		}
		g.closePath(); g.fill(); g.stroke();
	}
	g.restore();
}

function playGlassCutIn({ root, eyes, name }) {
	const ASSEMBLE = 420, BURST = 1500, TOTAL = 1850;
	const KEY = [0, 0.325]; // the keyhole, in the window's units: well under the eyes
	const still = reduced();
	return new Promise((resolve) => {
		let el = null, raf = 0, timer = 0, over = false;
		const done = () => {
			if (over) return;
			over = true;
			cancelAnimationFrame(raf); clearTimeout(timer);
			el?.remove();
			resolve();
		};
		try {
			const sw = root.clientWidth || innerWidth, sh = root.clientHeight || innerHeight;
			const dpr = Math.min(2, devicePixelRatio || 1);
			const W = Math.round(sw * dpr), H = Math.round(sh * dpr);
			const size = Math.min(0.86 * sw, 0.66 * sh), D = size * dpr, cx = W / 2, cy = H * 0.45;
			el = document.createElement('div');
			el.className = 'cutin is-glass';
			el.setAttribute('aria-hidden', 'true');
			const cv = document.createElement('canvas');
			cv.width = W; cv.height = H;
			const g = cv.getContext('2d');
			const word = document.createElement('div');
			word.className = 'cutin-glass-word';
			const letters = Array.from(String(name).toUpperCase());
			// Under the window even at its biggest.
			const top = sh * 0.45 + size * 0.56 + 6;
			const wide = isCjk(name) ? 1.14 : 0.84; // one letter and its spacing, in ems
			const font = Math.max(14, Math.min(size * 0.2, (sw * 0.92) / (Math.max(1, letters.length) * wide), (sh - top) / 1.35));
			word.style.top = `${top}px`;
			word.style.fontSize = `${font}px`;
			for (const ch of letters) {
				const s = document.createElement('span');
				s.textContent = ch;
				word.append(s);
			}
			el.append(cv, word);

			const panes = glassPanes();
			const cells = panes.map((p, i) => {
				const dist = Math.hypot(...p.c), kx = p.c[0] - KEY[0], ky = p.c[1] - KEY[1], reach = Math.hypot(kx, ky);
				return {
					path: trace(p.pts, 1.04), c: p.c, delay: (dist / 0.45) * 190,
					dir: dist > 1e-3 ? [p.c[0] / dist, p.c[1] / dist] : [0, -1],
					far: 0.5 + 0.4 * rand(i), spin: rand(i + 7) * 2 - 1,
					reach, out: reach > 1e-3 ? [kx / reach, ky / reach] : [0, -1], near: 1.6 * rand(i + 13) ** 2,
				};
			});
			// The lead lines in rings round the keyhole, for the light to run along:
			// ring[n] is the panes it reaches at step n, lit[n] all of them so far.
			const STEPS = 8, furthest = Math.max(...cells.map((c) => c.reach));
			const ring = Array.from({ length: STEPS }, () => new Path2D()), lit = Array.from({ length: STEPS }, () => new Path2D());
			panes.forEach((p, i) => {
				const n = Math.min(STEPS - 1, Math.floor((cells[i].reach / furthest) * STEPS)), path = trace(p.pts);
				ring[n].addPath(path);
				for (let k = n; k < STEPS; k++) lit[k].addPath(path);
			});
			const keyhole = new Path2D();
			keyhole.arc(0, 0.295, 0.038, Math.PI * 0.7, Math.PI * 2.3);
			keyhole.lineTo(0.036, 0.385); keyhole.lineTo(-0.036, 0.385);
			keyhole.closePath();
			const art = document.createElement('canvas');
			art.width = art.height = Math.ceil(D * 1.04);
			const half = art.width / 2;
			let pic = typeof eyes === 'string' ? null : eyes, seen = null;
			if (typeof eyes === 'string' && eyes) { pic = new Image(); pic.src = eyes; }
			const paint = () => { paintWindow(art, panes, pic); seen = drawable(pic) ? look(pic) : null; };
			paint();

			// One pane cut from the art, moved by (dx, dy) diameters about its own centre.
			const shard = (cell, zoom, dx, dy, turn, scale, alpha) => {
				const x = cell.c[0] * D, y = cell.c[1] * D;
				g.save();
				g.globalAlpha = alpha;
				g.translate(cx, cy);
				g.scale(zoom, zoom);
				g.translate(x + dx * D, y + dy * D);
				g.rotate(turn);
				g.scale(scale, scale);
				g.translate(-x, -y);
				g.scale(D, D);
				g.clip(cell.path);
				g.scale(1 / D, 1 / D);
				g.drawImage(art, -half, -half);
				g.restore();
			};
			const whole = (zoom) => g.drawImage(art, cx - half * zoom, cy - half * zoom, art.width * zoom, art.width * zoom);
			// The light behind the window: hard rays in the panes' colours, and
			// patches of it drifting over the night.
			const behind = (t, alpha) => {
				if (alpha <= 0) return;
				const tones = ['#4F9BE0', '#E9B949', '#5B3E99', '#D4577A'];
				const far = Math.hypot(W, H), strength = (0.14 + 0.2 * clamp01((t - 300) / 900) + 0.12 * kick(t)) * alpha;
				g.save();
				g.globalCompositeOperation = 'lighter';
				for (let k = 0; k < 12; k++) {
					const a = (k * Math.PI) / 6 + t / 3200, w = 0.06 + 0.06 * rand(k + 3);
					g.globalAlpha = Math.min(1, strength * (1.2 + rand(k)));
					g.fillStyle = tones[k % 4];
					poly(g, [[cx, cy], [cx + far * Math.cos(a - w), cy + far * Math.sin(a - w)], [cx + far * Math.cos(a + w), cy + far * Math.sin(a + w)]]);
					g.fill();
				}
				for (let k = 0; k < 9; k++) {
					const x = rand(k + 200) * W + Math.sin(t / 700 + k) * 14 * dpr, y = rand(k + 230) * H - (t / 1000) * 12 * dpr, r = (14 + 30 * rand(k + 260)) * dpr;
					g.globalAlpha = 0.16 * alpha;
					g.fillStyle = tones[(k + 1) % 4];
					poly(g, [[x, y - r], [x + r * 0.6, y - r * 0.1], [x + r * 0.2, y + r], [x - r * 0.7, y + r * 0.3]]);
					g.fill();
				}
				g.restore();
			};
			// The keyhole opens and its light runs out along the lead, pane by pane.
			const unlock = (t, zoom, u) => {
				const open = still ? 1 : clamp01((t - 870) / 130);
				if (!open) return;
				const run = still ? 1 : clamp01((t - POWER) / 230);
				const n = Math.min(STEPS - 1, Math.floor(run * STEPS));
				g.save();
				g.translate(cx, cy);
				g.scale(zoom * D, zoom * D);
				g.globalCompositeOperation = 'lighter';
				if (run > 0 && !u) {
					for (const [width, colour, path] of [[0.022, 'rgba(255,200,90,0.5)', lit[n]], [0.006, '#FFF6D0', lit[n]], [run < 1 ? 0.03 : 0.008, 'rgba(255,246,208,0.55)', ring[n]]]) {
						g.strokeStyle = colour; g.lineWidth = width; g.stroke(path);
					}
				}
				const r = 0.13 + 0.04 * kick(t) + 0.3 * u;
				const halo = g.createRadialGradient(...KEY, 0, ...KEY, r);
				halo.addColorStop(0, 'rgba(255,240,180,0.85)'); halo.addColorStop(1, 'rgba(255,240,180,0)');
				g.fillStyle = halo;
				g.beginPath(); g.arc(...KEY, r, 0, Math.PI * 2); g.fill();
				g.globalCompositeOperation = 'source-over';
				const e = still ? 1 : easeBack(open);
				g.translate(...KEY); g.scale(e, e); g.translate(-KEY[0], -KEY[1]);
				g.fillStyle = '#FFF6D0'; g.fill(keyhole);
				g.strokeStyle = INK; g.lineWidth = 0.012; g.stroke(keyhole);
				g.restore();
			};
			const frame = (t) => {
				const u = clamp01((t - BURST) / (TOTAL - BURST));
				g.clearRect(0, 0, W, H);
				paintNight(g, W, H, cy, D, dpr, t, clamp01(t / 120) * (1 - u));
				behind(t, clamp01(t / 300) * (1 - u));
				const zoom = 1 + 0.06 * clamp01((t - ASSEMBLE) / (BURST - ASSEMBLE)) + 0.04 * kick(t);
				if (t < ASSEMBLE) {
					for (const cell of cells) {
						const p = clamp01((t - cell.delay) / 225);
						if (!p) continue;
						const e = easeBack(p), away = (1 - e) * cell.far;
						shard(cell, 1, cell.dir[0] * away, cell.dir[1] * away, (1 - e) * cell.spin, 0.2 + 0.8 * e, clamp01(p * 3));
					}
				} else if (t < BURST) {
					whole(zoom);
					// One band of light across the glass.
					const s = (t - 500) / 500;
					if (s > 0 && s < 1) {
						const r = (D / 2) * zoom, at = (s * 3 - 1.5) * r;
						g.save();
						g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.clip();
						g.globalCompositeOperation = 'lighter';
						const light = g.createLinearGradient(cx + at - r * 0.3, cy + at - r * 0.3, cx + at + r * 0.3, cy + at + r * 0.3);
						light.addColorStop(0, 'rgba(255,255,255,0)'); light.addColorStop(0.5, 'rgba(255,245,215,0.45)'); light.addColorStop(1, 'rgba(255,255,255,0)');
						g.fillStyle = light;
						g.fillRect(cx - r, cy - r, r * 2, r * 2);
						g.restore();
					}
					unlock(t, zoom, 0);
					if (seen) {
						const h = 0.47 * D * zoom; // the picture's height, as paintWindow places it
						const w = h * ((pic.naturalWidth || pic.width) / (pic.naturalHeight || pic.height));
						eyeGlow(g, seen.eyes, cx, cy + (seen.line - 0.55) * h, w, ignite(t), '#FFE7A0', '#FFFDF0');
					}
				} else {
					// Blown out from the keyhole; some shards come at the viewer.
					for (const cell of cells) {
						const away = u * cell.far * 1.2;
						shard(cell, zoom, cell.out[0] * away, cell.out[1] * away + 0.4 * u * u, u * cell.spin * 2.5, 1 + u * cell.near, 1 - u * u);
					}
					unlock(t, zoom, u);
				}
				// A short glint as the last ring closes.
				const glint = (t - 360) / 160;
				if (!still && glint > 0 && glint < 1) {
					g.save();
					g.globalCompositeOperation = 'lighter';
					g.strokeStyle = `rgba(255,255,255,${0.7 * Math.sin(glint * Math.PI)})`;
					g.lineWidth = D * 0.06;
					g.beginPath(); g.arc(cx, cy, D * 0.45, 0, Math.PI * 2); g.stroke();
					g.restore();
				}
				// The keyhole's light swallows the screen as the move begins.
				const fill = clamp01((t - (TOTAL - 120)) / 120);
				if (!still && fill > 0) {
					g.fillStyle = `rgba(255,246,208,${0.9 * fill})`;
					g.beginPath(); g.arc(cx, cy + KEY[1] * D, Math.hypot(W, H) * fill, 0, Math.PI * 2); g.fill();
				}
			};
			root.append(el);
			// The guess above is rough: shrink to the real width if it spills.
			const spread = [...word.children].reduce((n, s) => n + (s.offsetWidth || 0), 0);
			if (spread > sw * 0.92) word.style.fontSize = `${(font * sw * 0.92) / spread}px`;
			timer = setTimeout(done, (still ? 1000 : TOTAL) + 300);

			if (still) {
				// No flying glass: the finished window, a short fade in and out.
				frame(HELD);
				if (pic && !pic.complete) pic.onload = () => { if (!over) { paint(); frame(HELD); } };
				const a = el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 1000, easing: 'linear' });
				a.onfinish = done;
				a.oncancel = done;
				return;
			}
			if (pic && pic.complete === false) pic.onload = () => { if (!over) paint(); };
			const step = Math.min(45, 300 / Math.max(1, letters.length));
			[...word.children].forEach((s, i) => s.animate(
				[{ transform: 'translateY(0.8em)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }],
				{ duration: 260, delay: 350 + i * step, easing: 'cubic-bezier(.2,.9,.3,1.2)', fill: 'both' }));
			word.animate([{ opacity: 1 }, { opacity: 0 }], { duration: TOTAL - BURST, delay: BURST, fill: 'forwards' });
			const start = performance.now();
			const tick = () => {
				try {
					const t = performance.now() - start;
					if (t >= TOTAL) return done();
					frame(t);
					raf = requestAnimationFrame(tick);
				} catch (err) {
					console.warn('OneCraft: cut-in failed', err);
					done();
				}
			};
			tick();
		} catch (err) {
			console.warn('OneCraft: cut-in failed', err);
			done();
		}
	});
}

// -------------------------------------------- what the painted styles share ---

// An offscreen canvas and its context.
function sheet(w, h) {
	const c = document.createElement('canvas');
	c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h));
	return [c, c.getContext('2d')];
}
const drawable = (pic) => !!pic && (pic.naturalWidth ?? pic.width) > 0 && pic.complete !== false;
const isCjk = (s) => /[\u2e80-\u9fff\uff00-\uffef]/.test(s);
// A long shout breaks in two at the space nearest its middle.
function shoutLines(name) {
	const text = String(name).toUpperCase();
	const gaps = [...text.matchAll(/ /g)].map((m) => m.index).sort((a, b) => Math.abs(a - text.length / 2) - Math.abs(b - text.length / 2));
	return text.length > 9 && gaps.length ? [text.slice(0, gaps[0]), text.slice(gaps[0] + 1)] : [text];
}
// The widest line's width in ems.
function emWidth(g, lines, font) {
	g.font = font(100);
	return Math.max(0.6, ...lines.map((l) => g.measureText(l).width / 100));
}
// Where the pupils are (the fighters differ a lot): line is how far down the
// strip they sit (0 to 1); each eye's centre (dx from the middle, dy from the
// line) and half-size are in strip widths.
function look(pic) {
	const usual = { line: 0.52, eyes: [-1, 1].map((d) => ({ dx: d * 0.128, dy: 0, rx: 0.03, ry: 0.04 })) };
	try {
		const w = 600, h = 182, [, g] = sheet(w, h);
		g.drawImage(pic, 0, 0, w, h);
		const d = g.getImageData(0, 0, w, h).data, rows = [];
		const boxes = [0.372, 0.628].map((cx) => {
			let l = w, r = -1, t = h, b = -1;
			for (let y = 0; y < h; y++) for (let x = Math.round((cx - 0.05) * w); x < (cx + 0.05) * w; x++) {
				const i = (y * w + x) * 4;
				if (d[i + 3] > 200 && d[i] < 40 && d[i + 1] < 50 && d[i + 2] < 55 && d[i + 2] >= d[i]) {
					rows.push(y);
					l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
				}
			}
			return { l, r: r + 1, t, b: b + 1 };
		});
		rows.sort((a, b) => a - b);
		if (rows.length > 160 && boxes.every((e) => e.r > e.l)) {
			const line = Math.max(0.3, Math.min(0.65, rows[rows.length >> 1] / h));
			return { line, eyes: boxes.map((e) => ({ dx: (e.l + e.r) / 2 / w - 0.5, dy: ((e.t + e.b) / 2 - line * h) / w, rx: (e.r - e.l) / 2 / w, ry: (e.b - e.t) / 2 / w })) };
		}
	} catch { /* a picture that cannot be read: the usual place */ }
	return usual;
}
// The beat every close-up shares: the eyes ignite and the view kicks in.
const POWER = 950, HELD = 1100; // HELD: the reduced-motion still
const ignite = (t) => clamp01((t - POWER) / 130);
const kick = (t) => clamp01((t - POWER) / 60) * (1 - clamp01((t - POWER - 60) / 240));
const push = (t) => 1 + 0.06 * clamp01((t - 250) / 1200) + 0.04 * kick(t);
// Lit irises, strength s: a flat ring of colour hugging each pupil (which
// stays dark), a bright core line and a soft halo. (x, y) is the middle of the
// eye line on the canvas, w the strip's width there.
function eyeGlow(g, eyes, x, y, w, s, ring, core) {
	if (s <= 0) return;
	const TAU = Math.PI * 2, seen = g.globalAlpha; // the scene may be fading
	g.save();
	for (const eye of eyes) {
		const rx = eye.rx * w, ry = eye.ry * w, grow = 1 + 0.25 * Math.sin(Math.PI * s);
		g.save();
		g.translate(x + eye.dx * w, y + eye.dy * w);
		const oval = (k, j, back = false) => { g.moveTo(rx * k, 0); g.ellipse(0, 0, rx * k, ry * j, 0, back ? TAU : 0, back ? 0 : TAU, back); };
		g.globalAlpha = seen * s;
		g.fillStyle = ring;
		g.beginPath(); oval((1 + 0.5 * s) * grow, (1 + 0.34 * s) * grow); oval(1, 1, true); g.fill();
		g.strokeStyle = INK; g.lineWidth = rx * 0.1;
		g.beginPath(); oval((1 + 0.5 * s) * grow, (1 + 0.34 * s) * grow); g.stroke();
		g.strokeStyle = core; g.lineWidth = rx * 0.16;
		g.beginPath(); oval(1.14, 1.09); g.stroke();
		g.globalCompositeOperation = 'lighter';
		g.globalAlpha = seen * 0.5 * s;
		g.scale(rx, ry);
		const halo = g.createRadialGradient(0, 0, 1.1, 0, 0, 2.7);
		halo.addColorStop(0, 'rgba(0,0,0,0)'); halo.addColorStop(0.2, ring); halo.addColorStop(1, 'rgba(0,0,0,0)');
		g.fillStyle = halo;
		g.beginPath(); g.arc(0, 0, 2.7, 0, TAU); g.fill();
		g.restore();
	}
	g.restore();
}
// The eyes on their own canvas, w wide, faded to nothing round an oval.
function softEyes(pic, w, tint) {
	const h = w * ((pic.naturalHeight || pic.height) / (pic.naturalWidth || pic.width));
	const [c, g] = sheet(w, h);
	g.drawImage(pic, 0, 0, w, h);
	if (tint) {
		g.globalCompositeOperation = 'source-atop';
		g.fillStyle = tint; g.fillRect(0, 0, w, h);
	}
	g.globalCompositeOperation = 'destination-in';
	g.translate(w / 2, h / 2);
	g.scale(w * 0.36, h * 0.53);
	const fade = g.createRadialGradient(0, 0, 0, 0, 0, 1);
	fade.addColorStop(0, '#000'); fade.addColorStop(0.72, '#000'); fade.addColorStop(1, 'rgba(0,0,0,0)');
	g.fillStyle = fade;
	g.fillRect(-2, -2, 4, 4);
	return c;
}
function poly(g, pts) {
	g.beginPath();
	pts.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](x, y));
	g.closePath();
}
function sparkle(g, x, y, r, turn = 0) {
	g.beginPath();
	for (let k = 0; k < 8; k++) {
		const a = turn + (k * Math.PI) / 4, d = k % 2 ? r * 0.3 : r;
		g.lineTo(x + d * Math.cos(a), y + d * Math.sin(a));
	}
	g.closePath();
}

// The overlay, the eyes once loaded, the frame loop, the reduced-motion still
// and every way of ending. build() gets the canvas in device pixels (px is one
// CSS pixel) and returns paint() (the art drawn once) and frame(t in ms).
function playScene(key, build, { root, eyes, name }) {
	const TOTAL = 1850;
	const still = reduced();
	return new Promise((resolve) => {
		let el = null, raf = 0, timer = 0, over = false;
		const done = () => {
			if (over) return;
			over = true;
			cancelAnimationFrame(raf); clearTimeout(timer);
			el?.remove();
			resolve();
		};
		const fail = (err) => { console.warn('OneCraft: cut-in failed', err); done(); };
		try {
			const sw = root.clientWidth || innerWidth, sh = root.clientHeight || innerHeight;
			const px = Math.min(2, devicePixelRatio || 1);
			el = document.createElement('div');
			el.className = `cutin is-${key}`;
			el.setAttribute('aria-hidden', 'true');
			const [cv, g] = sheet(Math.round(sw * px), Math.round(sh * px));
			cv.className = 'cutin-sheet';
			el.append(cv);
			let pic = typeof eyes === 'string' ? null : eyes;
			if (typeof eyes === 'string' && eyes) { pic = new Image(); pic.src = eyes; }
			const scene = build({ g, W: cv.width, H: cv.height, px, name: String(name), still });
			const paint = () => scene.paint(drawable(pic) ? pic : null);
			const show = (t) => { g.clearRect(0, 0, cv.width, cv.height); g.save(); scene.frame(t); g.restore(); };
			paint();
			root.append(el);
			timer = setTimeout(done, still ? 1100 : TOTAL + 100);
			if (pic && pic.complete === false) pic.onload = () => {
				if (over) return;
				try { paint(); if (still) show(HELD); } catch (err) { fail(err); }
			};
			if (still) {
				show(HELD);
				const a = el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 1000, easing: 'linear' });
				a.onfinish = done;
				a.oncancel = done;
				return;
			}
			const start = performance.now();
			let shown = false;
			const tick = () => {
				try {
					const t = performance.now() - start;
					if (t >= TOTAL || (shown && el.isConnected === false)) return done();
					show(t);
					shown = true;
					raf = requestAnimationFrame(tick);
				} catch (err) { fail(err); }
			};
			tick();
		} catch (err) { fail(err); }
	});
}

// --------------------------------- 'scroll': a handscroll (Ruyi Jingu Bang) ---

function scrollScene({ g, W, H, px, name, still }) {
	const cx = W / 2, cy = H / 2;
	const rw = Math.max(12 * px, Math.min(30 * px, W * 0.035));
	const Pw = Math.min((W - 2 * rw - 8 * px) / 1.05, H * 1.9, 1150 * px);
	const Ph = Math.min(H - 4.4 * rw, H * 0.72, Pw * 1.15, 620 * px);
	const top = cy - Ph / 2, band = Ph * 0.085;
	const x0 = Pw * 0.025, x1 = Pw * 0.975, y0 = band * 1.25, y1 = Ph - band * 1.25, iw = x1 - x0, ih = y1 - y0;
	const font = (s) => `900 ${s}px "STKaiti","KaiTi","Kaiti SC",serif`;
	const GROWN = 1.42; // the shout's last step, and how finely it is painted
	const [art, a] = sheet(Pw, Ph), [words, w] = sheet(Pw * GROWN, Ph * GROWN), [rod, r] = sheet(rw * 1.6, Ph + 3.4 * rw);
	w.scale(GROWN, GROWN);
	const upright = isCjk(name);
	// Where the shout goes, and what is left for the eyes.
	let area = { x: x0, y: y0, w: iw, h: ih }, lines, size, cols;
	const tallOf = (ch) => (ch === '！' || ch === '!' ? 0.6 : 1);
	const tallAll = (col) => col.reduce((n, ch) => n + tallOf(ch), 0);
	if (upright) {
		const chars = Array.from(name);
		const per = chars.length > 8 ? Math.ceil(chars.length / 2) : chars.length;
		cols = [chars.slice(0, per), chars.slice(per)].filter((c) => c.length);
		size = Math.min((ih * 0.96) / Math.max(...cols.map(tallAll)), (iw * 0.22) / cols.length);
		area.w = iw - size * 1.2 * cols.length;
	} else {
		lines = shoutLines(name);
		size = Math.min((iw * 0.9) / emWidth(w, lines, font), (ih * 0.34) / lines.length, ih * 0.22);
		area.h = ih - size * (lines.length * 1.02 + 0.3);
	}
	const eh = Math.min((area.w * 1.6) / 3.3, area.h * 1.15), ew = eh * 3.3;
	const ex = area.x + area.w / 2, ey = area.y + area.h * 0.5;
	// The wording, on its own sheet so it can be brushed on.
	w.textAlign = 'center'; w.textBaseline = 'middle'; w.lineJoin = 'round';
	const brush = (text, x, y) => {
		w.font = font(size);
		w.strokeStyle = 'rgba(248,236,200,0.9)'; w.lineWidth = size * 0.2; w.strokeText(text, x, y);
		w.strokeStyle = w.fillStyle = INK; w.lineWidth = size * 0.055;
		w.strokeText(text, x, y); w.fillText(text, x, y);
	};
	// The shout grows from a fixed point: the middle of its own edge of the paper.
	const anchor = upright ? [x1, y0 + ih / 2] : [Pw / 2, y1];
	let halfW = 0;
	if (upright) {
		cols.forEach((col, c) => {
			const x = x1 - size * 1.2 * (c + 0.5);
			let y = y0 + (ih - size * tallAll(col)) / 2;
			for (const ch of col) { brush(ch, x, y + (size * tallOf(ch)) / 2); y += size * tallOf(ch); }
		});
	} else {
		lines.forEach((line, i) => brush(line, Pw / 2, y0 + area.h + size * (i * 1.02 + 0.55)));
		// One brush stroke under it: a fat start, a thin flick.
		const half = Math.min(iw * 0.47, (emWidth(w, lines, font) * size) / 2 + size * 0.2), y = y1 - size * 0.12;
		halfW = Math.max(half, (emWidth(w, lines, font) * size) / 2 + size * 0.1);
		w.fillStyle = INK;
		w.beginPath();
		w.moveTo(Pw / 2 - half, y);
		w.quadraticCurveTo(Pw / 2 - half * 0.4, y - size * 0.17, Pw / 2 + half, y - size * 0.1);
		w.quadraticCurveTo(Pw / 2, y - size * 0.02, Pw / 2 - half * 0.9, y + size * 0.1);
		w.closePath(); w.fill();
	}

	// One cloud of its own, so that it can drift: a curl of auspicious cloud is
	// thin at the tail, thick round the eye.
	const cs = Math.min(Ph * 0.085, Pw * 0.065);
	const [puff, c] = sheet(cs * 7, cs * 3.4);
	const curl = (x, y, s, dir) => {
		c.strokeStyle = INK; c.lineCap = 'round';
		let last = [x - dir * s * 2.2, y + s * 0.9];
		const to = (p, i, n) => {
			c.lineWidth = s * (0.03 + 0.15 * (i / n));
			c.beginPath(); c.moveTo(...last); c.lineTo(...p); c.stroke();
			last = p;
		};
		for (let i = 1; i <= 12; i++) to([x - dir * s * 2.2 * (1 - i / 12), y + s * 0.9 + s * 0.1 * Math.sin(i / 2)], i, 30);
		for (let i = 0; i <= 18; i++) {
			const t = (i / 18) * Math.PI * 2.4, d = s * (0.9 - 0.62 * (i / 18));
			to([x + dir * d * Math.sin(t), y + d * Math.cos(t)], i + 12, 30);
		}
	};
	const paintCloud = () => {
		const x = cs * 3, y = cs * 1.4;
		c.fillStyle = 'rgba(255,249,228,0.85)';
		c.beginPath();
		for (const [dx, dy, d] of [[-1.3, 0.35, 0.65], [0, 0, 1], [1.3, 0.35, 0.7]]) { c.moveTo(x + dx * cs + d * cs, y + dy * cs); c.arc(x + dx * cs, y + dy * cs, d * cs, 0, Math.PI * 2); }
		c.fill();
		curl(x - cs * 0.15, y, cs * 0.95, 1); curl(x + cs * 1.35, y + cs * 0.3, cs * 0.65, -1);
	};
	// Ink-wash mountains, far to near: a pale wash under each peak, a dry-brush
	// crest over it, and mist before the next range.
	const paintHills = () => {
		[[0.64, 5, 0.2, 0], [0.76, 4, 0.3, 40], [0.9, 3, 0.42, 90]].forEach(([level, count, dark, seed]) => {
			for (let k = 0; k < count; k++) {
				const n = seed + k * 9;
				const mid = ((k + 0.5 + (rand(n) - 0.5) * 0.7) / count) * Pw, half = (Pw / count) * (0.75 + 0.45 * rand(n + 1));
				const tall = Ph * (0.1 + 0.2 * rand(n + 2)), base = Ph * level;
				const ridge = Array.from({ length: 17 }, (_, i) => {
					const u = i / 8 - 1;
					return [mid + u * half, base - tall * (1 - Math.abs(u) ** 1.25) + (i % 8 ? (rand(n + i + 3) - 0.5) * tall * 0.16 : 0), Math.max(0, 1 - Math.abs(u))];
				});
				const wash = a.createLinearGradient(0, base - tall, 0, base + Ph * 0.06);
				wash.addColorStop(0, `rgba(36,58,66,${dark + 0.2})`); wash.addColorStop(1, 'rgba(36,58,66,0.02)');
				a.fillStyle = wash;
				poly(a, [...ridge, [mid + half, base + Ph * 0.08], [mid - half, base + Ph * 0.08]]); a.fill();
				// The crest: heavy at the summit, gone at the feet.
				a.fillStyle = `rgba(27,20,15,${0.3 + dark})`;
				poly(a, [...ridge, ...ridge.map(([x, y, thick], i) => [x, y + Ph * 0.02 * thick * (0.4 + rand(n + i + 30))]).reverse()]); a.fill();
				// Bristle marks, and a few strokes down the flanks.
				a.strokeStyle = `rgba(27,20,15,${0.2 + dark * 0.6})`; a.lineCap = 'round'; a.lineWidth = px;
				for (let j = 1; j <= 3; j++) {
					a.beginPath();
					ridge.forEach(([x, y, thick], i) => a[(i + j) % 4 ? 'lineTo' : 'moveTo'](x, y + Ph * (0.012 + 0.009 * j) * thick));
					a.stroke();
				}
				for (let j = 0; j < 5; j++) {
					const [x, y] = ridge[3 + j * 2 + (j > 2 ? 1 : 0)], long = tall * (0.25 + 0.35 * rand(n + j + 50)), lean = (x < mid ? -1 : 1) * long * 0.45;
					poly(a, [[x, y + px * 3], [x + lean * 0.4 + px * 4, y + long * 0.5], [x + lean, y + long], [x + lean * 0.4 - px * 3, y + long * 0.55]]); a.fill();
				}
			}
			const y = Ph * level, mist = a.createLinearGradient(0, y - Ph * 0.09, 0, y + Ph * 0.07);
			mist.addColorStop(0, 'rgba(245,232,194,0)'); mist.addColorStop(0.6, 'rgba(245,232,194,0.75)'); mist.addColorStop(1, 'rgba(245,232,194,0)');
			a.fillStyle = mist; a.fillRect(0, y - Ph * 0.09, Pw, Ph * 0.16);
		});
	};
	const paintPaper = () => {
		const base = a.createLinearGradient(0, 0, Pw, 0);
		base.addColorStop(0, '#cfb57c'); base.addColorStop(0.12, '#ecdcae'); base.addColorStop(0.5, '#f5e8c2'); base.addColorStop(0.88, '#ecdcae'); base.addColorStop(1, '#cfb57c');
		a.fillStyle = base; a.fillRect(0, 0, Pw, Ph);
		// Silk fibres.
		a.lineWidth = px;
		for (let i = 0; i < 260; i++) {
			const x = rand(i) * Pw, y = rand(i + 300) * Ph;
			a.strokeStyle = i % 2 ? 'rgba(120,90,40,0.14)' : 'rgba(255,255,240,0.3)';
			a.beginPath(); a.moveTo(x, y); a.lineTo(x + (6 + 14 * rand(i + 600)) * px, y + (rand(i + 900) - 0.5) * 2 * px); a.stroke();
		}
		paintHills();
		// Brocade edges: a key-fret in gold on deep blue, inked top and bottom.
		for (const y of [0, Ph - band]) {
			a.fillStyle = '#2c4764'; a.fillRect(0, y, Pw, band);
			const u = (band * 0.62) / 4, oy = y + band * 0.19;
			a.strokeStyle = '#d9b65a'; a.lineWidth = Math.max(px, u * 0.55); a.lineCap = 'butt';
			a.beginPath();
			for (let x = 0; x < Pw; x += u * 5) {
				[[0, 4], [0, 0], [4, 0], [4, 3], [2, 3], [2, 2]].forEach(([i, j], n) => a[n ? 'lineTo' : 'moveTo'](x + i * u, oy + j * u));
				a.moveTo(x, oy + 4 * u); a.lineTo(x + 5 * u, oy + 4 * u);
			}
			a.stroke();
			a.fillStyle = INK; a.fillRect(0, y, Pw, px * 3); a.fillRect(0, y + band - px * 3, Pw, px * 3);
		}
	};
	// One roller: dark wood, gold knobs.
	const paintRod = () => {
		const mid = rod.width / 2, knob = rw * 1.25;
		const wood = r.createLinearGradient(mid - rw / 2, 0, mid + rw / 2, 0);
		wood.addColorStop(0, '#2a150b'); wood.addColorStop(0.35, '#7a472a'); wood.addColorStop(1, '#241209');
		const gold = r.createLinearGradient(0, 0, rod.width, 0);
		gold.addColorStop(0, '#8a6420'); gold.addColorStop(0.35, '#ffe59a'); gold.addColorStop(1, '#a87b26');
		r.strokeStyle = INK; r.lineWidth = 2.5 * px;
		r.fillStyle = wood;
		r.fillRect(mid - rw / 2, knob, rw, rod.height - knob * 2); r.strokeRect(mid - rw / 2, knob, rw, rod.height - knob * 2);
		for (const [y, up] of [[knob, -1], [rod.height - knob, 1]]) {
			r.fillStyle = gold;
			r.beginPath(); r.rect(mid - rw * 0.68, y - rw * 0.2, rw * 1.36, rw * 0.4); r.fill(); r.stroke();
			r.beginPath(); r.arc(mid, y + up * rw * 0.62, rw * 0.46, 0, Math.PI * 2); r.fill(); r.stroke();
		}
	};
	// The eyes on their soft wash, apart from the paper so that they can push in.
	let face = null, seen = null, grown = 1;
	const paintEyes = (pic) => {
		for (let i = 0; i < 6; i++) {
			const x = ex + (rand(i + 11) - 0.5) * ew * 0.34, y = ey + (rand(i + 31) - 0.5) * eh * 0.4, d = eh * (0.45 + 0.3 * rand(i));
			const blot = a.createRadialGradient(x, y, 0, x, y, d);
			blot.addColorStop(0, 'rgba(40,52,66,0.3)'); blot.addColorStop(0.7, 'rgba(40,52,66,0.2)'); blot.addColorStop(1, 'rgba(40,52,66,0)');
			a.fillStyle = blot; a.fillRect(x - d, y - d, d * 2, d * 2);
		}
		seen = pic ? look(pic) : null;
		face = pic ? softEyes(pic, ew, 'rgba(206,160,80,0.16)') : null;
	};
	// The biggest the shout can get and still stay on the paper, off the eyes.
	const fit = () => {
		const eyes = seen?.eyes ?? [];
		let room;
		if (upright) {
			const right = ex + ew * 1.1 * Math.max(0.16, ...eyes.map((e) => e.dx + e.rx * 1.5));
			room = Math.min((anchor[0] - right) / (size * 1.2 * cols.length), (Ph / 2 - band) / ((size * Math.max(...cols.map(tallAll))) / 2));
		} else {
			const low = ey + ew * 1.1 * Math.max(0.055, ...eyes.map((e) => e.dy + e.ry * 1.35));
			room = Math.min((Pw * 0.485) / halfW, (y1 - low) / (y1 - (y0 + area.h - size * 0.05)));
		}
		return Math.max(0.3, Math.min(GROWN, room / 1.06));
	};
	// A tongue of flame licking out from the outer corner of each eye.
	const flames = (t, x, y, wide) => {
		const lit = still ? 1 : clamp01((t - POWER) / 140);
		if (!seen || !lit) return;
		g.lineJoin = 'round';
		for (const eye of seen.eyes) {
			const d = eye.dx < 0 ? -1 : 1, long = wide * 0.13 * (still ? 1 : easeBack(lit));
			g.save();
			g.translate(x + (eye.dx + d * eye.rx * 1.6) * wide, y + eye.dy * wide);
			g.scale(d, 1);
			g.rotate(-0.25 + (still ? 0 : Math.sin(t / 38 + d) * 0.07));
			for (const [k, colour] of [[1, '#ff7a1e'], [0.6, '#ffd24a']]) {
				const l = long * k, h = wide * eye.ry * 0.8 * k;
				g.beginPath();
				g.moveTo(0, -h * 0.6);
				g.bezierCurveTo(l * 0.35, -h * 1.5, l * 0.5, -h * 0.1, l, -h * 1.7);
				g.bezierCurveTo(l * 0.75, -h * 0.1, l * 0.8, h * 0.3, l * 0.62, h * 0.2);
				g.quadraticCurveTo(l * 0.35, h * 1.2, 0, h * 0.6);
				g.closePath();
				g.fillStyle = colour; g.fill();
				if (k === 1) { g.strokeStyle = INK; g.lineWidth = 2.5 * px; g.stroke(); }
			}
			g.restore();
		}
	};
	// The whole open scroll at time t, drawn into g2.
	const scroll = (g2, t) => {
		const p = clamp01(t / 450), over = 0.04 * Math.sin(Math.PI * clamp01((p - 0.6) / 0.4));
		const open = 0.03 + 0.97 * (p * p * (3 - 2 * p) + over);
		const shown = Pw * open, part = Pw * Math.min(1, open), sx = (Pw - part) / 2, left = cx - shown / 2;
		const paper = cx - Pw / 2; // where the paper's own left edge falls when open
		g2.drawImage(art, sx, 0, part, Ph, left, top, shown, Ph);
		g2.save();
		g2.beginPath(); g2.rect(left, top + band, shown, Ph - band * 2); g2.clip();
		// The sun behind the head.
		const sun = clamp01((t - 450) / 400), sr = eh * (0.52 + 0.05 * kick(t));
		if (sun > 0) {
			g2.globalAlpha = sun * 0.85;
			g2.beginPath(); g2.arc(paper + ex, top + ey - eh * 0.2, sr, 0, Math.PI * 2);
			g2.fillStyle = '#e8953a'; g2.fill();
			g2.strokeStyle = INK; g2.lineWidth = 3 * px; g2.stroke();
			g2.beginPath(); g2.arc(paper + ex, top + ey - eh * 0.2, sr * 0.82, 0, Math.PI * 2);
			g2.fillStyle = '#f6c65a'; g2.fill();
			g2.globalAlpha = 1;
		}
		// Clouds adrift and gold leaf rising.
		const drift = ((t - 600) / 1000) * cs * 0.9;
		[[x0 + cs * 2.6, y0 + cs * 1.3, 1, 1], [area.x + area.w - cs * 2.6, y0 + cs * 1.6, 0.8, -1], [x0 + cs * 3, y1 - cs * 1.5, 0.85, 1.4]].forEach(([x, y, k, way]) => {
			g2.drawImage(puff, paper + x - cs * 3 * k + drift * way, top + y - cs * 1.4 * k, puff.width * k, puff.height * k);
		});
		for (let i = 0; i < 46; i++) {
			const x = paper + x0 + rand(i + 5) * iw + Math.sin(t / 300 + i) * 4 * px, d = (1.5 + 4 * rand(i + 205) ** 2) * px;
			const y = top + y0 + ((((rand(i + 105) * ih - (t / 1000) * (14 + 34 * rand(i + 305)) * px) % ih) + ih) % ih);
			g2.fillStyle = i % 3 ? 'rgba(203,161,54,0.75)' : 'rgba(255,226,130,0.95)';
			poly(g2, [[x - d, y], [x - d * 0.2, y - d * 0.8], [x + d, y - d * 0.1], [x + d * 0.3, y + d * 0.7]]); g2.fill();
		}
		const z = push(t), x = paper + ex, y = top + ey;
		if (face) g2.drawImage(face, x - (ew * z) / 2, y - face.height * seen.line * z, ew * z, face.height * z);
		g2.restore();
		if (seen) {
			eyeGlow(g2, seen.eyes, x, y, ew * z, ignite(t), '#FFD24A', '#FFF6D0');
			flames(t, x, y, ew * z);
		}
		// The shout, brushed on, then grown in three hard steps.
		const k = clamp01((t - 360) / 420);
		if (k > 0) {
			const step = t >= 1000 ? 2 : t >= 880 ? 1 : 0;
			const bump = step && !still ? 0.06 * (1 - clamp01((t - [0, 880, 1000][step]) / 90)) : 0;
			const s = (grown * [1, 1.18, GROWN][step] * (1 + bump)) / GROWN;
			g2.save();
			g2.translate(paper + anchor[0], top + anchor[1]); g2.scale(s, s); g2.translate(-paper - anchor[0], -top - anchor[1]);
			g2.beginPath();
			if (upright) g2.rect(0, top, W, Ph * k); else g2.rect(paper, top, Pw * k, Ph);
			g2.clip();
			g2.drawImage(words, sx * GROWN, 0, part * GROWN, Ph * GROWN, left, top, shown, Ph);
			g2.restore();
		}
		g2.strokeStyle = INK; g2.lineWidth = 3 * px; g2.strokeRect(left, top, shown, Ph);
		for (const x of [left - rw * 0.4, left + shown + rw * 0.4]) g2.drawImage(rod, x - rod.width / 2, cy - rod.height / 2);
	};
	// The staff that bursts up through the paper: red, gold-capped.
	const staff = (tip) => {
		const wide = Math.max(18 * px, Math.min(W, H) * 0.06), long = H * 1.15, cap = wide * 2.2;
		g.strokeStyle = INK; g.lineWidth = 4 * px;
		const bar = (x, y, w, h, colour) => { g.fillStyle = colour; g.fillRect(x, y, w, h); g.strokeRect(x, y, w, h); };
		bar(cx - wide / 2, tip, wide, long, '#c4302b');
		g.fillStyle = '#ee6a4a'; g.fillRect(cx - wide * 0.28, tip + cap, wide * 0.18, long - cap * 2);
		for (const y of [tip, tip + long - cap]) {
			bar(cx - wide * 0.68, y, wide * 1.36, cap, '#f2c14e');
			bar(cx - wide * 0.68, y + cap * 0.3, wide * 1.36, cap * 0.12, '#fff0b0');
		}
	};
	const [snap, sn] = sheet(W, H);
	let snapped = false;
	// The torn line down the middle, the same for both halves.
	const tear = Array.from({ length: 25 }, (_, i) => [cx + (rand(i + 71) - 0.5) * rw * 1.1, top - rw * 3 + (i * (Ph + rw * 6)) / 24]);
	return {
		paint(pic) {
			a.clearRect(0, 0, Pw, Ph);
			c.clearRect(0, 0, puff.width, puff.height);
			paintPaper(); paintEyes(pic); paintRod(); paintCloud();
			grown = fit();
		},
		frame(t) {
			g.globalAlpha = clamp01(t / 100) * (1 - clamp01((t - 1650) / 200));
			g.fillStyle = 'rgba(22,16,12,0.78)'; g.fillRect(0, 0, W, H);
			g.globalAlpha = clamp01(t / 100);
			const split = clamp01((t - 1530) / 300);
			if (!split) scroll(g, t);
			else {
				if (!snapped) { scroll(sn, 1450); snapped = true; }
				for (const d of [-1, 1]) {
					g.save();
					g.globalAlpha = 1 - clamp01((split - 0.4) / 0.6);
					const away = 1 - (1 - split) ** 2;
					g.translate(cx + d * away * Pw * 0.4, top + Ph); g.rotate(d * away * 0.55); g.translate(-cx, -top - Ph);
					g.save();
					poly(g, [...tear, [d < 0 ? -rw : W + rw, tear[24][1]], [d < 0 ? -rw : W + rw, tear[0][1]]]);
					g.clip();
					g.drawImage(snap, 0, 0);
					g.restore();
					g.beginPath();
					tear.forEach(([x, y], i) => { if (y >= top && y <= top + Ph) g[i ? 'lineTo' : 'moveTo'](x, y); });
					g.lineJoin = 'miter';
					g.strokeStyle = '#fff6dc'; g.lineWidth = 7 * px; g.stroke();
					g.strokeStyle = INK; g.lineWidth = 2 * px; g.stroke();
					g.restore();
				}
			}
			if (t >= 1450) {
				g.globalAlpha = 1;
				const up = clamp01((t - 1450) / 120), gone = clamp01((t - 1630) / 200);
				staff(H + (top - rw * 3 - H) * up - gone * gone * H * 1.35);
			}
		},
	};
}

// -------------------------- 'alert': a control-room warning (Longinus spear) ---

function alertScene({ g, W, H, px, name, still }) {
	const R = Math.max(22 * px, Math.min(W, H) / 12), m = Math.max(12 * px, W * 0.03);
	const stripe = Math.max(7 * px, H * 0.018);
	// The slot the eyes show through, and the strip of picture in it.
	const ew = Math.min(W * (H > W ? 1.45 : 0.98), ((H * 0.4) / 0.68) * 3.3);
	const slot = (ew / 3.3) * 0.68, sy = H * 0.54;
	const upright = isCjk(name), squeeze = upright ? 0.78 : 0.64;
	const font = (s) => (upright ? `900 ${s}px "Songti SC","STSong","SimSun",serif` : `900 ${s}px "Times New Roman","Noto Serif",Georgia,serif`);
	const lines = shoutLines(name);
	const room = sy - slot / 2 - stripe - m * 1.6;
	const size = Math.min((W - m * 2.4) / (emWidth(g, lines, font) * squeeze + 0.1), room / (lines.length * 1.02 + 0.1), H * 0.22);
	// Where the spear lines stop: the cracks start there and the wall falls from there.
	const stop = [W / 2 - Math.max(5 * px, ew * 0.012), sy - slot / 2 - 8 * px];
	const hex = (x, y, r) => Array.from({ length: 6 }, (_, k) => [x + r * Math.cos((k * Math.PI) / 3), y + r * Math.sin((k * Math.PI) / 3)]);
	const corner = hex(0, 0, R * 0.9);
	const cells = [];
	for (let c = 0, x = 0; x < W + R; c++, x = c * R * 1.5) {
		for (let y = (c % 2) * R * 0.866; y < H + R; y += R * 1.732) {
			const i = cells.length, edge = Math.min(x, W - x, y, H - y) / (Math.min(W, H) / 2);
			const pick = rand(i + 3) + edge * 0.55;
			const out = Math.hypot(Math.max(0, Math.abs(x - W / 2) - ew * 0.2), Math.max(0, Math.abs(y - sy) - slot / 2));
			cells.push({
				x, y, delay: Math.max(0, edge) * 260 + rand(i) * 80, fill: pick < 0.16 ? '#FF8A1E' : pick < 0.36 ? '#C2203A' : '#07070a',
				ring: Math.floor(out / (R * 1.6)), drop: (Math.hypot(x - stop[0], y - stop[1]) / Math.hypot(W, H)) * 150 + rand(i + 9) * 20,
			});
		}
	}
	// Many hexagons as one path per colour: [cell, width, dy].
	const tiles = (list, fill, line) => {
		if (!list.length) return;
		g.fillStyle = fill; g.strokeStyle = line; g.lineWidth = 2 * px;
		g.beginPath();
		for (const [c, wide = 1, dy = 0] of list) {
			corner.forEach(([hx, hy], k) => g[k ? 'lineTo' : 'moveTo'](c.x + hx * wide, c.y + hy + dy));
			g.closePath();
		}
		g.fill(); g.stroke();
	};
	const period = stripe * 2.4;
	const [eyesArt, e] = sheet(ew, slot), [scan, s] = sheet(W, H), [title, tg] = sheet(W, H), [hazard, hz] = sheet(W + period, stripe);
	let seen = null, glyphs = [];
	const paintEyes = (pic) => {
		e.globalCompositeOperation = 'source-over';
		e.fillStyle = '#000'; e.fillRect(0, 0, ew, slot);
		seen = pic ? look(pic) : null;
		if (pic) {
			const h = ew * ((pic.naturalHeight || pic.height) / (pic.naturalWidth || pic.width));
			e.drawImage(pic, 0, slot / 2 - h * seen.line, ew, h);
			// Grey, much harder, red, then the lights of the skin burnt up.
			e.globalCompositeOperation = 'saturation';
			e.fillStyle = '#808080'; e.fillRect(0, 0, ew, slot);
			e.globalCompositeOperation = 'overlay';
			e.drawImage(eyesArt, 0, 0);
			e.drawImage(eyesArt, 0, 0);
			e.globalCompositeOperation = 'multiply';
			e.fillStyle = '#ff3a42'; e.fillRect(0, 0, ew, slot);
			e.globalCompositeOperation = 'color-dodge';
			e.fillStyle = '#5a3a30'; e.fillRect(0, 0, ew, slot);
			e.globalCompositeOperation = 'source-over';
			const side = e.createLinearGradient(0, 0, ew, 0);
			side.addColorStop(0.16, '#000'); side.addColorStop(0.24, 'rgba(0,0,0,0)'); side.addColorStop(0.76, 'rgba(0,0,0,0)'); side.addColorStop(0.84, '#000');
			e.fillStyle = side; e.fillRect(0, 0, ew, slot);
		}
	};
	const mono = Math.max(9 * px, Math.min(16 * px, W * 0.016));
	const card = { w: 0, h: size * (lines.length * 1.02) + m * 0.9 };
	const paintType = () => {
		// Scan lines.
		s.fillStyle = 'rgba(0,0,0,0.34)';
		for (let y = 0; y < H; y += 4 * px) s.fillRect(0, y, W, 1.6 * px);
		// The title card: tight, squeezed, flush to the top-left corner. Each
		// letter's own box is noted so that they can land one at a time.
		card.w = emWidth(tg, lines, font) * squeeze * size + m * 1.7;
		tg.save();
		tg.translate(m, stripe + m * 0.45);
		tg.scale(squeeze, 1);
		tg.font = font(size); tg.textAlign = 'left'; tg.textBaseline = 'top'; tg.lineJoin = 'miter';
		tg.fillStyle = tg.strokeStyle = '#fff'; tg.lineWidth = size * 0.035;
		glyphs = lines.flatMap((l, row) => {
			tg.strokeText(l, 0, row * size * 1.02 + size * 0.06); tg.fillText(l, 0, row * size * 1.02 + size * 0.06);
			const letters = Array.from(l);
			return letters.map((ch, i) => {
				const from = tg.measureText(letters.slice(0, i).join('')).width, to = tg.measureText(letters.slice(0, i + 1).join('')).width;
				const last = i === letters.length - 1 ? size * 0.2 : 0;
				return [m + from * squeeze, stripe + m * 0.45 + row * size * 1.02, (to - from) * squeeze + last, size * 1.08];
			});
		});
		tg.restore();
		hz.fillStyle = '#000'; hz.fillRect(0, 0, hazard.width, stripe);
		hz.fillStyle = '#FF8A1E';
		for (let x = -stripe; x < hazard.width; x += period) { poly(hz, [[x, stripe], [x + stripe, 0], [x + stripe * 2.2, 0], [x + stripe * 1.2, stripe]]); hz.fill(); }
	};
	// Made-up readouts that run while it waits.
	const readouts = (t) => {
		const tick = Math.floor(t / 50) * 50, p = clamp01((tick - 350) / 700), lock = Math.floor(p * 6);
		g.font = `700 ${mono}px Menlo,Consolas,"Courier New",monospace`; g.textBaseline = 'top';
		const block = (rows, x, y, align) => {
			const w = Math.max(...rows.map((l) => g.measureText(l).width));
			g.fillStyle = '#000'; g.fillRect(align === 'right' ? x - w - px * 6 : x - px * 6, y - px * 4, w + px * 12, rows.length * mono * 1.35 + px * 6);
			g.textAlign = align; g.fillStyle = '#FF8A1E';
			rows.forEach((l, i) => g.fillText(l, x, y + i * mono * 1.35));
		};
		block(['PATTERN  CRIMSON', `SYNC     ${(87.4 + 312.6 * p).toFixed(1).padStart(5, '0')}`, `DEPTH    ${Math.round(13500 - 9100 * p)}`], m, sy + slot / 2 + m * 0.8, 'left');
		block(['FIELD BREACH 03', 'SEQ  7-A-19', `LOCK ${'■'.repeat(lock)}${'□'.repeat(6 - lock)}`], W - m, H - stripe - m * 0.5 - mono * 4.1, 'right');
	};
	// A thin trace running just outside each edge of the slot.
	const wave = (t, y, way) => {
		const step = Math.floor(t / 40), gap = W / 60, out = way * 14 * px;
		g.strokeStyle = '#FF8A1E'; g.lineWidth = 1.5 * px;
		g.beginPath();
		for (let i = 0; i <= 60; i++) {
			const n = (i + way * step + 600) % 60;
			const amp = n % 15 < 3 ? 7 : 1.6;
			g.lineTo(i * gap, y + out + (rand(n + (way > 0 ? 40 : 0)) - 0.5) * amp * px);
		}
		g.stroke();
	};
	const cracks = (t) => {
		const p = still ? 1 : clamp01((t - 1000) / 90);
		if (!p) return;
		g.lineJoin = 'miter'; g.lineCap = 'butt';
		g.beginPath();
		for (let i = 0; i < 9; i++) {
			// Mostly upward and leftward, over the wall of hexagons.
			const a = Math.PI * (0.95 + 1.15 * (i / 8)) + (rand(i + 81) - 0.5) * 0.3, long = Math.hypot(W, H) * (0.18 + 0.22 * rand(i + 91)) * p;
			let [x, y] = stop;
			g.moveTo(x, y);
			for (let k = 1; k <= 5; k++) {
				const b = a + (rand(i * 7 + k) - 0.5) * 1.3;
				x += (Math.cos(b) * long) / 5; y += (Math.sin(b) * long) / 5;
				g.lineTo(x, y);
				if (k === 3) { g.lineTo(x + Math.cos(a + 0.9) * long * 0.2, y + Math.sin(a + 0.9) * long * 0.2); g.moveTo(x, y); }
			}
		}
		g.strokeStyle = '#FF8A1E'; g.lineWidth = 7 * px; g.stroke();
		g.strokeStyle = '#000'; g.lineWidth = 3.5 * px; g.stroke();
	};
	// Two red lines twisted round each other, stopping dead with a point.
	const spears = (t) => {
		const p = still ? 1 : clamp01((t - 930) / 70);
		if (!p) return;
		const [tx, y] = stop, tip = tx * p, twist = Math.max(30 * px, W * 0.07);
		g.lineJoin = 'round'; g.lineCap = 'round';
		for (const phase of [0, Math.PI]) {
			g.beginPath();
			for (let i = 0; i <= 36; i++) {
				const x = (tip * i) / 36, amp = 6 * px * clamp01((tip - x) / twist);
				g.lineTo(x, y + Math.sin((x / twist) * Math.PI * 2 + phase) * amp);
			}
			g.strokeStyle = INK; g.lineWidth = 7 * px; g.stroke();
			g.strokeStyle = '#ff2436'; g.lineWidth = 3.5 * px; g.stroke();
		}
		g.fillStyle = '#ff2436'; g.strokeStyle = INK; g.lineWidth = 2 * px;
		poly(g, [[tip, y], [tip - 16 * px, y - 7 * px], [tip - 11 * px, y], [tip - 16 * px, y + 7 * px]]);
		g.fill(); g.stroke();
	};
	const slit = (h, t) => {
		const y = sy - h / 2;
		g.fillStyle = '#000'; g.fillRect(0, y - 8 * px, W, h + 16 * px);
		if (h > 4 * px) {
			const z = push(t);
			g.save();
			g.beginPath(); g.rect(0, y, W, h); g.clip();
			g.drawImage(eyesArt, W / 2 - (ew * z) / 2, sy - (slot * z) / 2, ew * z, slot * z);
			if (seen) eyeGlow(g, seen.eyes, W / 2, sy, ew * z, ignite(t), '#FF9A2E', '#FFF4E0');
			g.restore();
		} else { g.fillStyle = '#fff'; g.fillRect(0, sy - 1.5 * px, W, 3 * px); }
		g.fillStyle = '#C2203A';
		g.fillRect(0, y - 4 * px, W, 4 * px); g.fillRect(0, y + h, W, 4 * px);
		g.fillStyle = INK;
		g.fillRect(0, y - 8 * px, W, 4 * px); g.fillRect(0, y + h + 4 * px, W, 4 * px);
	};
	return {
		paint(pic) { paintEyes(pic); tg.clearRect(0, 0, W, H); s.clearRect(0, 0, W, H); paintType(); },
		frame(t) {
			if (t >= 1470) {
				// The wall falls away from the crack outward, the line shortens to nothing.
				tiles(cells.flatMap((c) => {
					const p = clamp01((t - 1470 - c.drop) / 190);
					return p < 1 ? [[c, 1.13, p * p * H * 1.2]] : [];
				}), '#000', '#c2203a');
				const left = 1 - clamp01((t - 1520) / 240);
				g.fillStyle = '#fff'; g.fillRect((W * (1 - left)) / 2, sy - 1.5 * px, W * left, 3 * px);
				return;
			}
			g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
			const by = { '#07070a': [], '#FF8A1E': [], '#C2203A': [], '#4a0d18': [] };
			for (const c of cells) {
				const step = Math.floor((t - c.delay) / 40); // a flip in three hard steps
				if (step < 0) continue;
				// The alarm wave from the slot: orange as it arrives, then dim red.
				const age = t - 470 - c.ring * 90;
				by[age < 0 ? c.fill : age < 110 ? '#FF8A1E' : '#4a0d18'].push([c, [0.12, 0.6, 1][Math.min(2, step)]]);
			}
			for (const [fill, list] of Object.entries(by)) tiles(list, fill, '#6d0f1c');
			cracks(t);
			if (t >= 90) slit(slot * (1 - clamp01((t - 1420) / 50)), t);
			if (t >= 200) {
				g.fillStyle = '#000'; g.fillRect(0, stripe, card.w, card.h);
				const landed = still ? glyphs.length : Math.floor((t - 200) / 35) + 1;
				g.save();
				g.beginPath();
				glyphs.slice(0, landed).forEach((box) => g.rect(...box));
				g.clip();
				g.drawImage(title, 0, 0);
				g.restore();
				readouts(t);
				const run = ((Math.floor(t / 50) * 4 * px) % period);
				g.drawImage(hazard, -run, 0); g.drawImage(hazard, run - period, H - stripe);
				wave(t, sy - slot / 2, -1); wave(t, sy + slot / 2, 1);
				spears(t);
			}
			g.drawImage(scan, 0, 0);
		},
	};
}

// ------------------------- 'locket': a transformation card (the Moon Stick) ---

function locketScene({ g, W, H, px, name, still }) {
	const upright = isCjk(name);
	const Ow = Math.min(W * 0.9, (H - 16 * px) / 1.22, 860 * px);
	const cx = W / 2, cy = H / 2 - Ow * 0.14; // the heart's own centre
	const font = (s) => (upright ? `900 ${s}px "OneCraft ZH Shout","Yuanti SC","YouYuan","PingFang SC",sans-serif`
		: `700 ${s}px "Arial Rounded MT Bold","Shantell Sans",ui-rounded,sans-serif`);
	const lines = H > W ? shoutLines(name) : [name.toUpperCase()];
	const longest = Math.max(...lines.map((l) => l.length));
	const size = Math.min(Ow * 0.15, (W * 0.88) / (emWidth(g, lines, font) + 0.06 * longest + 0.4));
	// The heart as one closed line of points, from the notch round by the right.
	const curves = [[[0, -0.24], [0.1, -0.47], [0.5, -0.45], [0.5, -0.13]], [[0.5, -0.13], [0.5, 0.13], [0.2, 0.27], [0, 0.43]],
		[[0, 0.43], [-0.2, 0.27], [-0.5, 0.13], [-0.5, -0.13]], [[-0.5, -0.13], [-0.5, -0.45], [-0.1, -0.47], [0, -0.24]]];
	const heart = curves.flatMap((c) => Array.from({ length: 24 }, (_, i) => {
		const t = i / 24, u = 1 - t, k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
		return [0, 1].map((d) => c.reduce((sum, p, j) => sum + p[d] * k[j], 0) * Ow);
	}));
	const heartPath = new Path2D();
	heart.forEach(([x, y], i) => heartPath[i ? 'lineTo' : 'moveTo'](x, y));
	heartPath.closePath();
	const [back, b] = sheet(W, H), [face, f] = sheet(Ow * 1.2, Ow * 1.2), [eyesArt, e] = sheet(Ow * 1.2, Ow * 1.2);
	// The picture is wider than the heart, so the pupils sit well inside it.
	const ew = Ow / 0.66;
	let seen = null, tall = 0;
	const bokeh = Array.from({ length: 16 }, (_, i) => ({ x: rand(i) * W, y: rand(i + 20) * H, r: (10 + 34 * rand(i + 40)) * px }));
	const stars = Array.from({ length: 22 }, (_, i) => ({ x: rand(i + 60) * W, y: rand(i + 90) * H, r: (6 + 14 * rand(i + 130) ** 2) * px }));
	const paintBack = () => {
		const sky = b.createLinearGradient(0, 0, 0, H);
		sky.addColorStop(0, '#ffc4de'); sky.addColorStop(0.55, '#e9b6ee'); sky.addColorStop(1, '#a99be8');
		b.fillStyle = sky; b.fillRect(0, 0, W, H);
		// Screentone: dots that swell toward the foot.
		b.fillStyle = 'rgba(126,60,150,0.22)';
		const gap = 13 * px;
		for (let y = 0, row = 0; y < H; y += gap * 0.87, row++) {
			const r = gap * (0.06 + 0.3 * (y / H) ** 2);
			b.beginPath();
			for (let x = (row % 2) * gap * 0.5; x < W; x += gap) { b.moveTo(x + r, y); b.arc(x, y, r, 0, Math.PI * 2); }
			b.fill();
		}
	};
	const paintFace = (pic) => {
		const half = face.width / 2;
		f.setTransform(1, 0, 0, 1, 0, 0);
		f.clearRect(0, 0, face.width, face.height);
		f.translate(half, half);
		f.save();
		f.clip(heartPath);
		const glow = f.createRadialGradient(0, -Ow * 0.08, 0, 0, -Ow * 0.08, Ow * 0.6);
		glow.addColorStop(0, '#fffaf0'); glow.addColorStop(1, '#ffb3d6');
		f.fillStyle = glow; f.fillRect(-half, -half, face.width, face.height);
		f.restore();
		// The eyes and a blush under each, apart so that they can push in.
		e.setTransform(1, 0, 0, 1, 0, 0);
		e.clearRect(0, 0, eyesArt.width, eyesArt.height);
		e.translate(half, half);
		seen = pic ? look(pic) : null;
		if (!pic) return;
		tall = ew * ((pic.naturalHeight || pic.height) / (pic.naturalWidth || pic.width));
		e.drawImage(softEyes(pic, ew), -ew / 2, -tall * seen.line);
		for (const eye of seen.eyes) {
			e.save();
			e.translate((eye.dx + Math.sign(eye.dx) * 0.035) * ew, (eye.dy * ew) + tall * 0.24);
			e.scale(1, 0.5);
			const blush = e.createRadialGradient(0, 0, 0, 0, 0, ew * 0.075);
			blush.addColorStop(0, 'rgba(255,70,130,0.6)'); blush.addColorStop(1, 'rgba(255,70,130,0)');
			e.fillStyle = blush; e.fillRect(-ew * 0.08, -ew * 0.08, ew * 0.16, ew * 0.16);
			e.restore();
		}
	};
	// The eyes inside the heart: two big soft lights in each, which swell and
	// twinkle as the irises take their rim.
	const gaze = (t) => {
		if (!seen) return;
		const z = push(t), lit = ignite(t);
		g.save();
		g.translate(cx, cy);
		g.clip(heartPath);
		g.drawImage(eyesArt, (-eyesArt.width * z) / 2, (-eyesArt.height * z) / 2, eyesArt.width * z, eyesArt.height * z);
		eyeGlow(g, seen.eyes, 0, 0, ew * z, lit, '#ff6fae', '#ffd24a');
		const swell = (1 + 0.45 * lit + 0.6 * kick(t)) * z, twinkle = still ? 1 : 1 + 0.2 * lit * Math.sin(t / 55);
		g.fillStyle = 'rgba(255,255,255,0.95)';
		for (const eye of seen.eyes) {
			const x = eye.dx * ew * z, y = eye.dy * ew * z;
			g.beginPath(); g.arc(x - ew * 0.011, y - tall * 0.055 * z, ew * 0.013 * swell, 0, Math.PI * 2); g.fill();
			sparkle(g, x + ew * 0.014, y + tall * 0.045 * z, ew * 0.013 * swell * twinkle, lit * Math.PI * 0.25); g.fill();
		}
		g.restore();
	};
	// The frame up to share p of its way round: ink, gold rim, pink ribbon.
	const outline = (p) => {
		const pts = p < 1 ? heart.slice(0, Math.max(2, Math.round(p * heart.length) + 1)) : null;
		g.lineJoin = g.lineCap = 'round';
		for (const [width, colour] of [[0.074, INK], [0.052, '#f2c14e'], [0.026, '#ff6fae'], [0.006, '#ffd7ea']]) {
			g.strokeStyle = colour; g.lineWidth = Ow * width;
			if (pts) {
				g.beginPath();
				pts.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](cx + x, cy + y));
				g.stroke();
			} else {
				g.translate(cx, cy); g.stroke(heartPath); g.translate(-cx, -cy);
			}
		}
		return pts?.at(-1);
	};
	const inked = (fill, width = 2.5) => { g.fillStyle = fill; g.fill(); g.strokeStyle = INK; g.lineWidth = width * px; g.stroke(); };
	const crescent = (x, y, r, turn) => {
		g.save();
		g.translate(x, y); g.rotate(turn);
		g.beginPath();
		g.arc(0, 0, r, 0.45, Math.PI * 2 - 0.45);
		g.bezierCurveTo(-r * 0.75, -r * 0.8, -r * 0.75, r * 0.8, r * Math.cos(0.45), r * Math.sin(0.45));
		g.closePath();
		inked('#ffd24a', 3);
		g.restore();
	};
	const bow = (x, y, s) => {
		g.lineJoin = 'round';
		for (const d of [-1, 1]) {
			poly(g, [[x, y], [x + d * s * 0.35, y + s * 0.85], [x + d * s * 0.55, y + s * 0.62], [x + d * s * 0.85, y + s * 0.72]]); inked('#e8488f');
			g.beginPath(); g.moveTo(x, y);
			g.bezierCurveTo(x + d * s * 0.5, y - s * 0.8, x + d * s * 1.4, y - s * 0.45, x + d * s * 1.1, y + s * 0.1);
			g.bezierCurveTo(x + d * s * 0.9, y + s * 0.5, x + d * s * 0.35, y + s * 0.3, x, y);
			inked('#ff6fae');
		}
		g.beginPath(); g.arc(x, y, s * 0.24, 0, Math.PI * 2); inked('#f2c14e');
	};
	const locket = (t) => {
		g.drawImage(face, cx - face.width / 2, cy - face.height / 2);
		gaze(t);
		outline(1);
		for (let i = 6; i < heart.length; i += 8) {
			g.beginPath(); g.arc(cx + heart[i][0], cy + heart[i][1], Ow * 0.014, 0, Math.PI * 2); inked('#fffaf0', 1.5);
		}
		// The moon turns once on the beat.
		const spin = still ? 0 : clamp01((t - POWER) / 330);
		crescent(cx - Ow * 0.4, cy - Ow * 0.33, Ow * 0.095, -0.5 + Math.PI * 2 * spin * spin * (3 - 2 * spin));
		bow(cx, cy + Ow * 0.43, Ow * 0.11);
	};
	const petal = (x, y, r, turn, colour) => {
		g.save(); g.translate(x, y); g.rotate(turn);
		g.beginPath(); g.moveTo(0, -r); g.bezierCurveTo(r, -r * 0.4, r * 0.6, r, 0, r); g.bezierCurveTo(-r * 0.6, r, -r, -r * 0.4, 0, -r);
		inked(colour, 1.5);
		g.restore();
	};
	// What lives behind the heart: a turning sunburst, two ribbons sweeping
	// across in S curves and petals drifting down.
	const behind = (t) => {
		const far = Math.hypot(W, H), alpha = g.globalAlpha;
		g.fillStyle = 'rgba(255,111,174,0.2)';
		g.beginPath();
		for (let k = 0; k < 14; k++) {
			const a = (k * Math.PI) / 7 + t / 4200;
			g.moveTo(cx, cy);
			g.lineTo(cx + far * Math.cos(a), cy + far * Math.sin(a));
			g.lineTo(cx + far * Math.cos(a + Math.PI / 14), cy + far * Math.sin(a + Math.PI / 14));
			g.closePath();
		}
		g.fill();
		const head = still ? 1.1 : clamp01((t - 430) / 900) * 2.1;
		[['#ff6fae', -0.2, 1], ['#fff3d6', 0.2, -1]].forEach(([colour, level, way], n) => {
			const from = still ? 0 : Math.max(0, head - 1.1 - n * 0.1), to = Math.min(1, head - n * 0.1);
			if (to <= from) return;
			const edge = [-1, 1].map((side) => Array.from({ length: 21 }, (_, i) => {
				const u = from + ((to - from) * i) / 20, x = way > 0 ? u : 1 - u;
				const thick = Ow * 0.05 * (0.25 + Math.abs(Math.sin(u * 7 + n * 2))) * Math.min(1, Math.sin((Math.PI * i) / 20) * 3);
				return [-W * 0.05 + W * 1.1 * x, cy + Ow * (level + 0.26 * way * Math.sin(u * Math.PI * 2 + t / 600)) + side * thick];
			}));
			poly(g, [...edge[0], ...edge[1].reverse()]);
			g.lineJoin = 'round'; inked(colour, 2.5);
		});
		for (let i = 0; i < 14; i++) {
			const x = rand(i + 301) * W + Math.sin(t / 420 + i) * 14 * px, y = (rand(i + 331) * H + (t / 1000) * (30 + 50 * rand(i + 361)) * px) % H;
			petal(x, y, (6 + 7 * rand(i + 391)) * px, t / 500 + i, i % 2 ? '#ff8fc0' : '#ffd7ea');
		}
		g.globalAlpha = alpha;
	};
	// One glint running round the gold rim.
	const glint = (t) => {
		const p = (t - 560) / 420;
		if (still || p <= 0 || p >= 1) return;
		const at = Math.floor(p * heart.length);
		g.strokeStyle = '#fffdf0'; g.lineWidth = Ow * 0.03; g.lineCap = 'round';
		g.beginPath();
		for (let i = Math.max(0, at - 12); i <= at; i++) g.lineTo(cx + heart[i][0], cy + heart[i][1]);
		g.stroke();
		sparkle(g, cx + heart[at][0], cy + heart[at][1], Ow * 0.075, p * 6); inked('#fffdf0', 1.5);
	};
	// The heart beats twice, and each beat sends a heart-shaped ring outward.
	const BEATS = [[POWER, 0.06], [POWER + 180, 0.04]];
	const pulse = (t) => (still ? 1 : BEATS.reduce((n, [at, by]) => n + by * Math.sin(Math.PI * clamp01((t - at) / 160)), 1));
	const rings = (t) => {
		for (const [at] of BEATS) {
			const p = (t - at) / 340;
			if (still || p <= 0 || p >= 1) continue;
			g.save();
			g.globalAlpha = 1 - p;
			g.translate(cx, cy); g.scale(1 + p * 0.65, 1 + p * 0.65);
			g.strokeStyle = INK; g.lineWidth = Ow * 0.03 * (1 - p * 0.5); g.stroke(heartPath);
			g.strokeStyle = '#ffd7ea'; g.lineWidth = Ow * 0.016 * (1 - p * 0.5); g.stroke(heartPath);
			g.restore();
		}
	};
	// The shout, curved along an arc under the frame.
	const word = (t) => {
		g.font = font(size); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
		let count = 0;
		lines.forEach((line, row) => {
			const letters = Array.from(line);
			const widths = letters.map((ch) => g.measureText(ch).width + size * 0.06);
			const total = widths.reduce((x, y) => x + y, 0), radius = Math.max(Ow * 0.85, total / 0.95);
			const low = cy + Ow * 0.43 + Ow * 0.09 + size * (0.75 + row * 1.3);
			let along = -total / 2;
			letters.forEach((ch, i) => {
				const a = (along + widths[i] / 2) / radius, p = popped(t) ? 1 : clamp01((t - 520 - count++ * 22) / 200);
				along += widths[i];
				if (!p) return;
				g.save();
				g.translate(cx + radius * Math.sin(a), low - radius * (1 - Math.cos(a)));
				g.rotate(-a);
				g.scale(easeBack(p), easeBack(p));
				g.strokeStyle = INK; g.lineWidth = size * 0.34; g.strokeText(ch, 0, 0);
				g.strokeStyle = '#ff5fa8'; g.lineWidth = size * 0.2; g.strokeText(ch, 0, 0);
				g.fillStyle = '#fff3d6'; g.fillText(ch, 0, 0);
				g.restore();
			});
		});
	};
	const popped = (t) => t >= 1000; // the lettering has all popped in by then
	return {
		paint(pic) { paintBack(); paintFace(pic); },
		frame(t) {
			const u = clamp01((t - 1450) / 400);
			g.globalAlpha = clamp01(t / 110) * (1 - clamp01((u - 0.35) / 0.65));
			g.drawImage(back, 0, 0);
			behind(t);
			const rise = (y, speed) => ((((y - (t / 1000) * speed) % H) + H) % H);
			for (const c of bokeh) {
				g.fillStyle = 'rgba(255,255,255,0.22)'; g.beginPath(); g.arc(c.x, rise(c.y, c.r * 1.4), c.r, 0, Math.PI * 2); g.fill();
				g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 2 * px; g.stroke();
			}
			stars.forEach((c, i) => {
				sparkle(g, c.x, rise(c.y, c.r * 4), c.r * (0.7 + 0.35 * Math.sin(t / 110 + i * 2)), i);
				inked(i % 3 ? '#fff' : '#fff3a8', 1.5);
			});
			g.globalAlpha = 1;
			if (t < 430) {
				// The ribbon draws the heart, the gold moon riding its end.
				const [x, y] = outline(clamp01(t / 420)) ?? heart[0];
				crescent(cx + x, cy + y, Ow * 0.095, (t / 420) * Math.PI * 2 - 0.5);
			} else if (t < 1450) {
				const fill = clamp01((t - 430) / 180);
				const beat = (1 + 0.035 * Math.sin(fill * Math.PI)) * pulse(t);
				rings(t);
				g.save();
				g.translate(cx, cy); g.scale(beat, beat); g.translate(-cx, -cy);
				locket(t);
				glint(t);
				if (fill < 1) { g.globalAlpha = 1 - fill; g.translate(cx, cy); g.fillStyle = '#ffd7ea'; g.fill(heartPath); }
				g.restore();
				word(t);
			} else {
				// The two halves swing open and it all turns to petals and stars,
				// which spiral up and away, leaving a crescent of light.
				if (u < 0.6) for (const d of [-1, 1]) {
					g.save();
					g.globalAlpha = 1 - u / 0.6;
					g.translate(cx, cy + Ow * 0.43); g.rotate(d * u * u * 2.2); g.translate(-cx, -cy - Ow * 0.43);
					g.beginPath(); g.rect(d < 0 ? cx - Ow : cx, cy - Ow, Ow, Ow * 2); g.clip();
					locket(1450);
					g.restore();
				}
				g.globalAlpha = 1 - clamp01((u - 0.75) / 0.25);
				for (let i = 0; i < 70; i++) {
					const [fx, fy] = heart[(i * 11) % heart.length], reach = 0.3 + 0.7 * rand(i + 2);
					const turn = Math.atan2(fy, fx) + u * u * (5 + 3 * rand(i + 5)), far = Math.hypot(fx, fy) * reach * (1 + u * 1.6 - u * u * 1.8);
					const x = cx + far * Math.cos(turn);
					const y = cy + far * Math.sin(turn) * 0.7 - u * u * (0.5 + 0.9 * rand(i + 6)) * H;
					const r = (7 + 11 * rand(i + 8)) * px * (0.4 + 0.6 * clamp01(u * 8));
					if (i % 3) petal(x, y, r, turn * 2 + i, i % 2 ? '#ff8fc0' : '#ffd7ea');
					else { sparkle(g, x, y, r * 1.2, u * 3 + i); inked('#ffe27a', 1.5); }
				}
				const moon = clamp01((u - 0.3) / 0.3);
				if (moon > 0) {
					const r = Ow * 0.2 * easeBack(moon), y = cy - Ow * 0.06;
					g.globalAlpha = 1 - clamp01((u - 0.88) / 0.12);
					const halo = g.createRadialGradient(cx, y, 0, cx, y, r * 2.4);
					halo.addColorStop(0, 'rgba(255,250,215,0.85)'); halo.addColorStop(1, 'rgba(255,250,215,0)');
					g.fillStyle = halo; g.beginPath(); g.arc(cx, y, r * 2.4, 0, Math.PI * 2); g.fill();
					crescent(cx, y, r, -0.5);
				}
				if (u < 0.4) { g.globalAlpha = 1 - u / 0.4; word(1400); }
			}
		},
	};
}

// ------------------------------- 'steel': in the flat of the blade (Buster) ---

function steelScene({ g, W, H, px, name, still }) {
	const tall = H > W * 1.15, th = ((tall ? 58 : 24) * Math.PI) / 180, cos = Math.cos(th), sin = Math.sin(th);
	// The eyes stay level with the screen; the shout takes the room left over.
	const ew = tall ? W * 1.25 : Math.min(W * 0.64, H * 1.42), eh = ew / 3.3;
	const eye = tall ? [W / 2, H * 0.6] : [W * 0.42, H * 0.5];
	const room = tall ? [0, H * 0.02, W, eye[1] - eh * 0.34] : [eye[0] + ew * 0.31, H * 0.02, W, H * 0.98];
	const at = [(room[0] + room[2]) / 2, tall ? (room[1] + room[3]) / 2 : H * 0.44];
	const C = [(eye[0] + at[0]) / 2, (eye[1] + at[1]) / 2];
	const Bw = tall ? W * 1.08 : H * 1.02, diag = Math.hypot(W, H);
	// Screen to blade: u along it (to the tip), v across it (the edge is -v).
	const toBlade = ([x, y]) => [(x - C[0]) * cos - (y - C[1]) * sin, (x - C[0]) * sin + (y - C[1]) * cos];
	// The two holes, and the blade's guard end just beyond them: low on the
	// left, clear of the face.
	const lift = Bw * 0.23, near = [C[0] + lift * sin, C[1] + lift * cos];
	const [holeU, holeV] = tall ? [Bw * 0.11 - Math.min((H * 0.96 - near[1]) / sin, (near[0] - W * 0.03) / cos), lift] : toBlade([W * 0.09, H * 0.76]);
	const guard = holeU - Bw * 0.11;
	const upright = isCjk(name);
	const font = (s) => (upright ? `900 ${s}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`
		: `900 ${s}px "Rockwell Extra Bold",Rockwell,"Roboto Slab","Arial Black",serif`);
	const lines = shoutLines(name), em = emWidth(g, lines, font) + 0.2, tallEm = lines.length * 1.08 + 0.42;
	// The biggest size whose tilted box stays in the room.
	const half = [Math.max(1, Math.min(at[0] - room[0], room[2] - at[0]) - 6 * px), Math.max(1, Math.min(at[1] - room[1], room[3] - at[1]))];
	const size = Math.min((2 * half[0]) / (cos * em + sin * tallEm), (2 * half[1]) / (sin * em + cos * tallEm), 190 * px);
	const u0 = guard - Bw * 0.5, u1 = diag * 1.1, v0 = -Bw * 0.56, len = u1 - u0;
	const k = Math.min(1, Math.sqrt(4.5e6 / (len * Bw * 1.12)));
	const [blade, b] = sheet(len * k, Bw * 1.12 * k), [word, w] = sheet(em * size + size, tallEm * size + size * 0.4);
	const [mako, mk] = sheet(word.width, word.height); // the same word, lit green
	let face = null, seen = null;
	// The slab's outline, with two bites out of the edge.
	const top = -Bw / 2, nick = (u, d) => [[u - d, top], [u - d * 0.2, top + d * 0.8], [u + d * 0.2, top + d * 0.35], [u + d * 0.9, top]];
	const shape = [[guard, top], ...nick(guard + Bw * 0.55, Bw * 0.035), ...nick(guard + Bw * 1.25, Bw * 0.022), [u1, top], [u1, Bw / 2], [guard, Bw / 2]];
	const paintBlade = () => {
		b.setTransform(1, 0, 0, 1, 0, 0);
		b.clearRect(0, 0, blade.width, blade.height);
		b.setTransform(k, 0, 0, k, -u0 * k, -v0 * k);
		b.lineJoin = 'round'; b.lineCap = 'round';
		// The grip, wrapped, and its collar below the guard end.
		b.fillStyle = '#3b2a22'; b.fillRect(u0, -Bw * 0.09, guard - u0, Bw * 0.18);
		b.strokeStyle = INK; b.lineWidth = 5 * px;
		for (let u = u0; u < guard; u += Bw * 0.07) { b.beginPath(); b.moveTo(u, -Bw * 0.09); b.lineTo(u + Bw * 0.05, Bw * 0.09); b.stroke(); }
		b.fillStyle = '#585f69'; b.fillRect(guard - Bw * 0.1, -Bw * 0.3, Bw * 0.1, Bw * 0.6); b.strokeRect(guard - Bw * 0.1, -Bw * 0.3, Bw * 0.1, Bw * 0.6);
		b.save();
		poly(b, shape); b.clip();
		const steel = b.createLinearGradient(0, top, 0, Bw / 2);
		steel.addColorStop(0, '#8fa3b8'); steel.addColorStop(0.45, '#aebfce'); steel.addColorStop(0.7, '#7a8da4'); steel.addColorStop(1, '#4b5c73');
		b.fillStyle = steel; b.fillRect(guard, top, u1 - guard, Bw);
		// Brushed grain and scratches.
		for (let i = 0; i < 520; i++) {
			const u = guard + rand(i) * (u1 - guard), v = top + rand(i + 700) * Bw;
			b.strokeStyle = i % 2 ? 'rgba(255,255,255,0.2)' : 'rgba(20,32,50,0.18)';
			b.lineWidth = (0.6 + 1.6 * rand(i + 900)) * px;
			b.beginPath(); b.moveTo(u, v); b.lineTo(u + Bw * (0.1 + 0.3 * rand(i + 1100)), v); b.stroke();
		}
		for (let i = 0; i < 9; i++) {
			const u = guard + Bw * (0.2 + 2 * rand(i + 40)), v = top + Bw * (0.2 + 0.75 * rand(i + 50)), d = Bw * (0.04 + 0.09 * rand(i + 60));
			for (const [off, colour] of [[0, 'rgba(20,28,40,0.7)'], [2.5 * px, 'rgba(255,255,255,0.6)']]) {
				b.strokeStyle = colour; b.lineWidth = 2 * px;
				b.beginPath(); b.moveTo(u, v + off); b.lineTo(u + d, v - d * 0.3 + off); b.stroke();
			}
		}
		// The bevel: a bright edge with its ink line.
		const bevel = Bw * 0.11;
		b.fillStyle = 'rgba(232,244,255,0.88)'; b.fillRect(guard, top, u1 - guard, bevel);
		b.fillStyle = '#fff'; b.fillRect(guard, top + bevel * 0.18, u1 - guard, bevel * 0.16);
		b.strokeStyle = INK; b.lineWidth = 5 * px;
		b.beginPath(); b.moveTo(guard, top + bevel); b.lineTo(u1, top + bevel); b.stroke();
		b.restore();
		b.strokeStyle = INK; b.lineWidth = 12 * px;
		poly(b, shape); b.stroke();
	};
	// Two holes by the guard, a glass orb in each; f is its flare.
	const BEVEL = Bw * 0.11;
	const orb = (i, f) => {
		const [hi, mid, low] = [['#eafff0', '#3fd47a', '#0d5b38'], ['#fffbe0', '#f4c93a', '#8a5a08']][i];
		const u = holeU + i * Bw * 0.19, v = holeV, r = Bw * 0.07;
		g.fillStyle = '#141b26'; g.beginPath(); g.arc(u, v, r, 0, Math.PI * 2); g.fill();
		g.strokeStyle = INK; g.lineWidth = 7 * px; g.stroke();
		const glass = g.createRadialGradient(u - r * 0.25, v - r * 0.3, 0, u, v, r * 0.76);
		glass.addColorStop(0, hi); glass.addColorStop(0.4, mid); glass.addColorStop(1, low);
		g.fillStyle = glass; g.beginPath(); g.arc(u, v, r * 0.76, 0, Math.PI * 2); g.fill();
		g.lineWidth = 3 * px; g.stroke();
		g.fillStyle = '#fff'; g.beginPath(); g.arc(u - r * 0.28, v - r * 0.3, r * 0.13, 0, Math.PI * 2); g.fill();
		if (!f) return;
		g.save();
		g.globalCompositeOperation = 'lighter';
		const halo = g.createRadialGradient(u, v, 0, u, v, r * 2.6);
		halo.addColorStop(0, hi); halo.addColorStop(0.3, mid); halo.addColorStop(1, 'rgba(0,0,0,0)');
		g.globalAlpha = 0.75 * f;
		g.fillStyle = halo; g.beginPath(); g.arc(u, v, r * 2.6, 0, Math.PI * 2); g.fill();
		g.fillStyle = hi;
		sparkle(g, u, v, r * 2.3 * f, th); g.fill();
		g.restore();
	};
	// The shout, cut into the steel: a lit lower lip under a dark groove.
	const paintWord = () => {
		w.clearRect(0, 0, word.width, word.height);
		mk.clearRect(0, 0, mako.width, mako.height);
		w.font = font(size); w.textAlign = 'center'; w.textBaseline = 'middle'; w.lineJoin = 'miter';
		lines.forEach((line, i) => {
			const x = word.width / 2, y = size * (0.74 + i * 1.08);
			const cut = (dy, colour, width) => { w.fillStyle = w.strokeStyle = colour; w.lineWidth = size * width; w.strokeText(line, x, y + dy); w.fillText(line, x, y + dy); };
			cut(size * 0.06, '#f2f8ff', 0.09);
			cut(-size * 0.025, INK, 0.09);
			cut(size * 0.012, '#27364a', 0.02);
			mk.font = w.font; mk.textAlign = 'center'; mk.textBaseline = 'middle'; mk.lineJoin = 'round';
			mk.strokeStyle = 'rgba(53,224,126,0.55)'; mk.lineWidth = size * 0.17; mk.strokeText(line, x, y);
			mk.strokeStyle = INK; mk.lineWidth = size * 0.07; mk.strokeText(line, x, y);
			mk.fillStyle = '#6FE3B4'; mk.fillText(line, x, y);
			mk.strokeStyle = '#EFFFF8'; mk.lineWidth = size * 0.015; mk.strokeText(line, x, y);
		});
	};
	const gauge = (p) => {
		const n = 14, wide = Math.min(em * size, size * 3.6), x = -wide / 2, y = (tallEm / 2 - 0.3) * size;
		for (let i = 0; i < n; i++) {
			const on = i < Math.round(p * n);
			if (on) {
				g.fillStyle = 'rgba(53,224,126,0.35)';
				g.fillRect(x + (i * wide) / n - 3 * px, y - 4 * px, (wide / n) * 0.72 + 6 * px, size * 0.17 + 8 * px);
			}
			g.fillStyle = on ? '#8dffb4' : '#22303f';
			g.fillRect(x + (i * wide) / n, y, (wide / n) * 0.72, size * 0.17);
			g.strokeStyle = INK; g.lineWidth = 2 * px; g.strokeRect(x + (i * wide) / n, y, (wide / n) * 0.72, size * 0.17);
		}
	};
	const back = (t, alpha) => {
		if (alpha <= 0) return;
		g.globalAlpha = alpha;
		const deep = g.createRadialGradient(C[0], C[1], 0, C[0], C[1], diag * 0.62);
		deep.addColorStop(0, '#1d6b45'); deep.addColorStop(0.55, '#0a2a1d'); deep.addColorStop(1, '#020806');
		g.fillStyle = deep; g.fillRect(0, 0, W, H);
		// The lifestream: long currents winding up past the blade.
		g.strokeStyle = INK; g.lineWidth = 2 * px; g.lineJoin = 'round';
		for (let i = 0; i < 6; i++) {
			const long = H * (0.65 + 0.4 * rand(i + 2)), x = W * ((i + 0.3 + 0.4 * rand(i + 12)) / 6);
			const head = H - ((((t / 1000) * H * (0.4 + 0.45 * rand(i + 22)) + rand(i + 32) * H * 2) % (H + long)));
			const sides = [-1, 1].map((side) => Array.from({ length: 19 }, (_, j) => {
				const y = head + (long * j) / 18, wide = (7 + 13 * rand(i + 42)) * px * Math.sin((Math.PI * j) / 18) ** 0.7;
				return [x + Math.sin(y / (H * 0.13) + i * 2.1) * (18 + 22 * rand(i + 52)) * px + side * wide, y];
			}));
			g.fillStyle = ['rgba(53,224,126,0.55)', 'rgba(111,227,180,0.4)', 'rgba(201,255,217,0.35)'][i % 3];
			poly(g, [...sides[0], ...sides[1].reverse()]); g.fill(); g.stroke();
		}
		g.lineWidth = px;
		for (let i = 0; i < 40; i++) {
			const x = rand(i + 3) * W + Math.sin(t / 420 + i) * 8 * px, r = (2 + 4 * rand(i + 43)) * px;
			const y = (((rand(i + 23) * H - (t / 1000) * (30 + 70 * rand(i + 63)) * px) % H) + H) % H;
			g.fillStyle = i % 3 ? '#57e394' : '#c9ffd9';
			g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); g.stroke();
		}
		g.globalAlpha = 1;
	};
	return {
		paint(pic) {
			paintBlade(); paintWord();
			seen = pic ? look(pic) : null;
			// The eyes as the flat mirrors them: cooled.
			face = pic ? softEyes(pic, ew, 'rgba(40,110,180,0.3)') : null;
		},
		frame(t) {
			const out = clamp01((t - 1480) / 170), slam = clamp01(t / 230);
			back(t, clamp01(t / 90) * (1 - out));
			// In along its own length, a hard stop, a shudder; out sideways.
			const shake = t > 230 && t < 460 ? Math.sin((t - 230) / 17) * 11 * px * (1 - (t - 230) / 230)
				: t > 960 && t < 1090 ? Math.sin((t - 960) / 11) * 7 * px * (1 - (t - 960) / 130) : 0;
			const slide = -(1 - slam ** 2.4) * diag * 2 + shake, swing = out * out * (Bw + diag);
			const ox = slide * cos + swing * sin, oy = -slide * sin + swing * cos;
			if (out < 1) {
				g.save();
				g.translate(C[0] + ox, C[1] + oy);
				g.rotate(-th);
				g.drawImage(blade, u0, v0, len, Bw * 1.12);
				const z = push(t);
				if (face) {
					// Level with the screen, and under the bright edge.
					g.save();
					g.beginPath(); g.rect(guard, top + BEVEL + 3 * px, u1 - guard, Bw - BEVEL - 9 * px); g.clip();
					g.translate(...toBlade(eye));
					g.rotate(th);
					g.globalAlpha = 0.95;
					g.drawImage(face, (-ew * z) / 2, -face.height * seen.line * z, ew * z, face.height * z);
					g.restore();
				}
				orb(0, clamp01((t - 860) / 60) * (1 - 0.4 * clamp01((t - 940) / 200)));
				orb(1, clamp01((t - 940) / 60) * (1 - 0.4 * clamp01((t - 1020) / 80)));
				// Green light rushes along the edge to the tip.
				const rush = clamp01((t - 1330) / 180);
				if (rush > 0) {
					const u = guard + rush * rush * (diag * 0.95 - guard);
					g.save();
					g.globalCompositeOperation = 'lighter';
					g.fillStyle = 'rgba(53,224,126,0.75)'; g.fillRect(guard, top, u - guard, BEVEL);
					g.fillStyle = 'rgba(53,224,126,0.3)'; g.fillRect(guard, top - BEVEL * 0.5, u - guard, BEVEL * 2);
					g.fillStyle = '#EFFFF8';
					g.fillRect(guard, top + BEVEL * 0.3, u - guard, BEVEL * 0.3);
					sparkle(g, u, top + BEVEL / 2, Bw * 0.16); g.fill();
					g.restore();
				}
				// Inked sparks thrown off the edge as it shudders.
				const fly = (t - 970) / 280;
				if (!still && fly > 0 && fly < 1) {
					const mid = toBlade(eye)[0];
					g.strokeStyle = INK; g.lineWidth = 2 * px; g.lineJoin = 'miter';
					for (let i = 0; i < 18; i++) {
						const a = -Math.PI / 2 + (rand(i + 401) - 0.5) * 2.2, far = Bw * (0.04 + 0.34 * rand(i + 431)) * (1 - (1 - fly) ** 2);
						const long = Bw * (0.04 + 0.06 * rand(i + 461)) * (1 - fly), wide = Bw * 0.012 * (1 - fly);
						const x = mid + (rand(i + 491) - 0.5) * Bw * 1.2 + Math.cos(a) * far, y = top + Math.sin(a) * far;
						const dx = Math.cos(a), dy = Math.sin(a);
						g.fillStyle = i % 2 ? '#EFFFF8' : '#6FE3B4';
						poly(g, [[x, y], [x + dx * long - dy * wide, y + dy * long + dx * wide], [x + dx * long * 2.4, y + dy * long * 2.4], [x + dx * long + dy * wide, y + dy * long - dx * wide]]);
						g.fill(); g.stroke();
					}
				}
				// One slanting band of light across the metal.
				const s = (t - 280) / 620;
				if (s > 0 && s < 1) {
					const u = guard + s * (diag * 0.9 - guard), d = Bw * 0.2;
					g.beginPath(); g.rect(guard, top, u1 - guard, Bw); g.clip();
					g.globalCompositeOperation = 'lighter';
					const light = g.createLinearGradient(u - d, -d * 0.6, u + d, d * 0.6);
					light.addColorStop(0, 'rgba(160,210,255,0)'); light.addColorStop(0.5, 'rgba(200,230,255,0.42)'); light.addColorStop(1, 'rgba(160,210,255,0)');
					g.fillStyle = light; g.fillRect(guard, top, u1 - guard, Bw);
				}
				g.restore();
				if (seen) eyeGlow(g, seen.eyes, eye[0] + ox, eye[1] + oy, ew * z, ignite(t), '#6FE3B4', '#EFFFF8');
				if (t >= 250) {
					g.save();
					g.translate(at[0] + ox, at[1] + oy);
					g.rotate(-th);
					g.globalAlpha = clamp01((t - 250) / 90);
					g.drawImage(word, -word.width / 2, -(tallEm * size) / 2);
					gauge(clamp01((t - 300) / 550));
					// Mako runs through the chiselled letters, first to last.
					const sweep = clamp01((t - 870) / 200);
					if (sweep > 0) {
						g.save();
						g.beginPath();
						lines.forEach((line, i) => {
							const p = clamp01(sweep * lines.length - i);
							if (p) g.rect(-word.width / 2, -(tallEm * size) / 2 + (i ? size * (0.2 + i * 1.08) : 0), word.width * p, size * (i ? 1.08 : 1.28));
						});
						g.clip();
						g.drawImage(mako, -word.width / 2, -(tallEm * size) / 2);
						g.restore();
					}
					// Sparks off the chisel.
					const sp = (t - 260) / 320;
					if (sp > 0 && sp < 1) {
						g.lineCap = 'round';
						for (let i = 0; i < 26; i++) {
							const x = (rand(i) - 0.5) * (em - 0.2) * size, y = (rand(i + 9) - 0.5) * (tallEm - 0.5) * size;
							const a = rand(i + 19) * Math.PI * 2, far = size * (0.2 + 0.7 * rand(i + 29)) * sp, tail = size * 0.2 * (1 - sp);
							g.strokeStyle = i % 2 ? '#fff6c2' : '#ffb13b'; g.lineWidth = 3 * px * (1 - sp);
							g.beginPath(); g.moveTo(x + Math.cos(a) * far, y + Math.sin(a) * far); g.lineTo(x + Math.cos(a) * (far + tail), y + Math.sin(a) * (far + tail)); g.stroke();
						}
					}
					g.restore();
				}
			}
			// The line of light the swing leaves, which snaps shut.
			const left = 1 - clamp01((t - 1700) / 140);
			if (t >= 1510 && left > 0) {
				const d = diag * left ** 2;
				g.lineCap = 'round';
				for (const [width, colour] of [[11, 'rgba(90,240,160,0.35)'], [4, '#f4fff8']]) {
					g.strokeStyle = colour; g.lineWidth = width * px * left;
					g.beginPath(); g.moveTo(C[0] - d * cos, C[1] + d * sin); g.lineTo(C[0] + d * cos, C[1] - d * sin); g.stroke();
				}
			}
		},
	};
}

// The close-ups a move may name; without one (or when masked) it is the strip.
const STYLES = {
	glass: playGlassCutIn,
	scroll: (o) => playScene('scroll', scrollScene, o),
	alert: (o) => playScene('alert', alertScene, o),
	locket: (o) => playScene('locket', locketScene, o),
	steel: (o) => playScene('steel', steelScene, o),
};
