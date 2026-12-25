// The relic ultimate's cut-in: a Persona-style torn black strip slams across
// the screen with the striker's eyes in it, the skill's name shouted above in
// a big inked comic word over a burst of speed lines. A move may name its own
// style instead ('glass': a round stained-glass window). Styles: onecraft-cutin.css.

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
// mosaic instead (a cloaked relic's skill stays secret). style: 'glass' plays
// the stained-glass window (never when masked). Resolves when it has cleared away.
export function playCutIn({ root, eyes = null, name = '', colour = '#ffd36a', masked = false, style } = {}) {
	if (!root) return Promise.resolve();
	if (style === 'glass' && !masked) return playGlassCutIn({ root, eyes, name });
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
	const ASSEMBLE = 420, BURST = 1550, TOTAL = 1850;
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
			const top = sh * 0.45 + size * 0.53 + 6;
			const font = Math.max(14, Math.min(size * 0.15, (sw * 0.92) / (Math.max(1, letters.length) * 1.15), (sh - top) * 0.7));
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
				const dist = Math.hypot(...p.c);
				return {
					path: trace(p.pts, 1.04), c: p.c, delay: (dist / 0.45) * 190,
					dir: dist > 1e-3 ? [p.c[0] / dist, p.c[1] / dist] : [0, -1],
					far: 0.5 + 0.4 * rand(i), spin: rand(i + 7) * 2 - 1,
				};
			});
			const art = document.createElement('canvas');
			art.width = art.height = Math.ceil(D * 1.04);
			const half = art.width / 2;
			let pic = typeof eyes === 'string' ? null : eyes;
			if (typeof eyes === 'string' && eyes) { pic = new Image(); pic.src = eyes; }
			paintWindow(art, panes, pic);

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
			const frame = (t) => {
				const u = clamp01((t - BURST) / (TOTAL - BURST));
				g.clearRect(0, 0, W, H);
				paintNight(g, W, H, cy, D, dpr, t, clamp01(t / 120) * (1 - u));
				const zoom = 1 + 0.05 * clamp01((t - ASSEMBLE) / (BURST - ASSEMBLE));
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
					const s = (t - 650) / 600;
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
				} else {
					for (const cell of cells) {
						const away = u * cell.far;
						shard(cell, zoom, cell.dir[0] * away, cell.dir[1] * away + 0.6 * u * u, u * cell.spin * 2.5, 1, 1 - u * u);
					}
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
				const flash = 1 - (t - BURST) / 130;
				if (!still && t >= BURST && flash > 0) {
					g.fillStyle = `rgba(255,255,255,${0.6 * flash})`;
					g.fillRect(0, 0, W, H);
				}
			};
			root.append(el);
			timer = setTimeout(done, (still ? 1000 : TOTAL) + 300);

			if (still) {
				// No flying glass: the finished window, a short fade in and out.
				frame(1000);
				if (pic && !pic.complete) pic.onload = () => { paintWindow(art, panes, pic); frame(1000); };
				const a = el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 1000, easing: 'linear' });
				a.onfinish = done;
				a.oncancel = done;
				return;
			}
			if (pic && pic.complete === false) pic.onload = () => { if (!over) paintWindow(art, panes, pic); };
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
