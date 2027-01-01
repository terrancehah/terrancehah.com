(function () {
	'use strict';

	const kit = globalThis.Draft;
	const { upsample, contour } = kit.geo;

	// ---------- Pure helpers (also loaded by the node check) ----------

	// Glyph positions at equal arc length along contour lines, so each reads as one thin line.
	// Strong lines go first; where two lines run into each other the later one gives way.
	// Only different lines are checked against each other, never a line against itself.
	function* glyphSteps(lines, options) {
		const size = options.size || 1;
		const step = options.step || 3.8 * size;
		// index digits are wider, so they need a little more room
		const strongStep = options.strongStep || step * 4.4 / 3.8;
		const gap = options.gap || 5 * size;
		const minGlyphs = options.minGlyphs === undefined ? 4 : options.minGlyphs;
		const minRun = options.minRun || 6;
		const hash = new Map();
		const glyphs = [];
		const key = (cx, cy) => cx * 65536 + cy;
		const crowded = (x, y) => {
			const cx = Math.floor(x / gap);
			const cy = Math.floor(y / gap);
			for (let i = cx - 1; i <= cx + 1; i++) {
				for (let j = cy - 1; j <= cy + 1; j++) {
					const list = hash.get(key(i, j));
					if (!list) continue;
					for (const g of list) if ((g.x - x) * (g.x - x) + (g.y - y) * (g.y - y) < gap * gap) return true;
				}
			}
			return false;
		};
		const prepared = lines.map((line, index) => {
			const p = line.closed ? line.pts.concat(line.pts[0], line.pts[1]) : line.pts;
			const at = [0];
			for (let i = 2; i < p.length; i += 2) at.push(at[at.length - 1] + Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]));
			return { line, index, p, at, total: at[at.length - 1] };
		});
		prepared.sort((a, b) => (b.line.strong ? 1 : 0) - (a.line.strong ? 1 : 0) || b.total - a.total);

		for (const { line, index, p, at, total } of prepared) {
			yield;
			const want = line.strong ? strongStep : step;
			const count = Math.floor(total / want);
			// a tiny loop would only be a blob of digits
			if (count < minGlyphs || (line.closed && count < 14)) continue;
			// a loop shares out its remainder so there is no seam; an open line is centred
			const space = line.closed ? total / count : want;
			const first = line.closed ? space / 2 : (total - (count - 1) * space) / 2;
			let seg = 1;
			const point = d => {
				while (seg < at.length - 1 && at[seg] < d) seg++;
				while (seg > 1 && at[seg - 1] > d) seg--;
				const t = (d - at[seg - 1]) / (at[seg] - at[seg - 1] || 1);
				const i = seg * 2;
				return [p[i - 2] + (p[i] - p[i - 2]) * t, p[i - 1] + (p[i + 1] - p[i - 1]) * t];
			};
			const slots = [];
			let back = false;
			for (let k = 0; k < count; k++) {
				const d = first + k * space;
				const [x, y] = point(d);
				const a = point(Math.max(0, d - want));
				const b = point(Math.min(total, d + want));
				let angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
				// wide hysteresis so near-vertical stretches do not flip back and forth
				const cos = Math.cos(angle);
				if (cos < -0.35 || (!k && cos < 0)) back = true;
				else if (cos > 0.35) back = false;
				if (back) angle += angle > 0 ? -Math.PI : Math.PI;
				slots.push({ x, y, angle, back, blocked: crowded(x, y) });
			}
			// a stretch left between two clashes would read as dots, so it goes too
			const clash = slots.findIndex(s => s.blocked);
			if (clash >= 0) {
				const from = line.closed ? clash : 0;
				let run = [];
				for (let n = 0; n <= count; n++) {
					const s = n < count ? slots[(from + n) % count] : null;
					if (s && !s.blocked) run.push(s);
					else {
						if (run.length < minRun) for (const r of run) r.blocked = true;
						run = [];
					}
				}
			}
			const text = Math.round(line.value).toString(2);
			for (let start = 0; start < count;) {
				let end = start;
				while (end + 1 < count && slots[end + 1].back === slots[start].back) end++;
				for (let k = start; k <= end; k++) {
					const s = slots[k];
					if (s.blocked) continue;
					// a leftward run is turned upright, so its characters are dealt from the other end
					const phase = s.back ? start + end - k : k;
					const g = { x: s.x, y: s.y, angle: s.angle, bit: +text[phase % text.length], strong: !!line.strong, line: index, run: start, slot: k, phase };
					glyphs.push(g);
				}
				start = end + 1;
			}
			// entered only now, so the line never collides with itself
			for (let i = glyphs.length - 1; i >= 0 && glyphs[i].line === index; i--) {
				const g = glyphs[i];
				const k = key(Math.floor(g.x / gap), Math.floor(g.y / gap));
				if (!hash.has(k)) hash.set(k, []);
				hash.get(k).push(g);
			}
		}
		return glyphs;
	}

	// runs a stepped job to its end at once
	const drain = steps => {
		let step = steps.next();
		while (!step.done) step = steps.next();
		return step.value;
	};
	const placeGlyphs = (lines, options) => drain(glyphSteps(lines, options));

	// marching squares output (grid units) -> screen pixels
	const toPixels = (line, x0, y0, cw, ch) => line.pts.map((v, i) => (i % 2 ? y0 + v * ch : x0 + v * cw));

	// same approach as the opening: uniform scale that puts the focus where asked and never uncovers an edge
	function fitView(bounds, K, W, H, focus, fx, fy) {
		const { north, south, east, west } = bounds;
		const wx = (focus[1] - west) * K;
		const wy = north - focus[0];
		const s = Math.max(fx * W / wx, (1 - fx) * W / ((east - west) * K - wx), fy * H / wy, (1 - fy) * H / (north - south - wy));
		return { s, ox: fx * W - wx * s, oy: fy * H - wy * s };
	}

	// the part of the Kinabalu grid on screen, and its contour lines in pixels
	function kinabaluView(data, full, W, H) {
		const { north, south, east, west } = data.bounds;
		const K = Math.cos(6.07 * Math.PI / 180);
		const { s, ox, oy } = fitView(data.bounds, K, W, H, kit.SUMMIT || [6.0753, 116.5586], 0.5, 0.45);
		const cw = (east - west) * K * s / (full.cols - 1);
		const ch = (north - south) * s / (full.rows - 1);
		const clampInt = (v, a, b) => Math.max(a, Math.min(b, v));
		const x0 = clampInt(Math.floor(-ox / cw), 0, full.cols - 2);
		const x1 = clampInt(Math.ceil((W - ox) / cw), 1, full.cols - 1);
		const y0 = clampInt(Math.floor(-oy / ch), 0, full.rows - 2);
		const y1 = clampInt(Math.ceil((H - oy) / ch), 1, full.rows - 1);
		const sub = { cols: x1 - x0 + 1, rows: y1 - y0 + 1, v: new Float32Array((x1 - x0 + 1) * (y1 - y0 + 1)) };
		for (let y = 0; y < sub.rows; y++) sub.v.set(full.v.subarray((y0 + y) * full.cols + x0, (y0 + y) * full.cols + x0 + sub.cols), y * sub.cols);
		const left = ox + x0 * cw;
		const top = oy + y0 * ch;
		const lines = (step) => {
			const out = [];
			let min = Infinity;
			let max = -Infinity;
			for (const v of sub.v) {
				min = Math.min(min, v);
				max = Math.max(max, v);
			}
			for (let level = Math.ceil(min / step) * step; level < max; level += step) {
				for (const line of contour(sub, level, false)) {
					out.push({ pts: toPixels(line, left, top, cw, ch), closed: line.closed, value: level, strong: level % 500 === 0 });
				}
			}
			return out;
		};
		const heightAt = (x, y) => {
			const i = clampInt(Math.round((x - left) / cw), 0, sub.cols - 1);
			const j = clampInt(Math.round((y - top) / ch), 0, sub.rows - 1);
			return sub.v[j * sub.cols + i];
		};
		return { sub, left, top, cw, ch, lines, heightAt };
	}

	kit.tech = { placeGlyphs, toPixels, fitView, kinabaluView };
	if (typeof document === 'undefined') return;

	// ---------- Binary contours ----------

	const { $, css, clamp, ramp, metres, el } = kit;
	const root = document.documentElement;
	const still = matchMedia('(prefers-reduced-motion: reduce)');
	const ratio = () => Math.min(window.devicePixelRatio || 1, 2);

	// runs a stepped job a few milliseconds at a time in idle moments, or all at once
	const idle = fn => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 120 }) : setTimeout(fn, 16));
	kit.sliced = (steps, done) => {
		const job = { done: false, dead: false };
		const step = () => {
			if (!steps.next().done) return;
			job.done = true;
			done();
		};
		const run = () => {
			const start = performance.now();
			while (!job.done && !job.dead && performance.now() - start < 4) step();
			if (!job.done && !job.dead) idle(run);
		};
		job.finish = () => {
			while (!job.done && !job.dead) step();
		};
		idle(run);
		return job;
	};

	// one ticker for every shuffling canvas; it stops when none is on screen.
	const live = new Set();
	const resets = new Set();
	let timer = 0;
	function wake() {
		const needed = live.size > 0 && !document.hidden && !still.matches;
		if (needed && !timer) timer = setInterval(() => live.forEach(tick => tick()), 55);
		if (!needed && timer) {
			clearInterval(timer);
			timer = 0;
		}
	}
	document.addEventListener('visibilitychange', wake);
	still.addEventListener('change', () => {
		// stillness shows the true values, not wherever the shuffle stopped
		if (still.matches) resets.forEach(reset => reset());
		wake();
	});

	// how much larger than the smallest readable digits they are set: the closing has room around
	// its lines, the full-screen map needs gaps between them
	const digitSize = width => (width < 700 ? 1.5 : 1.75);
	const mapDigitSize = width => (width < 700 ? 1.1 : 1.25);
	const facesAt = k => [{ size: 5.5 * k, w: 3.6 * k, h: 4.8 * k }, { size: 6.5 * k, w: 4.2 * k, h: 5.8 * k }];
	const tileCache = new Map();
	// an opaque tile, so drawing one over the old digit is the whole swap
	function tile(color, ground, bit, face, dpr) {
		const id = [color, ground, bit, face.size, dpr].join();
		let c = tileCache.get(id);
		if (!c) {
			c = document.createElement('canvas');
			// oversampled so rotated digits stay crisp
			c.width = Math.round(face.w * dpr * 2);
			c.height = Math.round(face.h * dpr * 2);
			const x = c.getContext('2d');
			x.scale(c.width / face.w, c.height / face.h);
			x.fillStyle = ground;
			x.fillRect(0, 0, face.w, face.h);
			x.font = '500 ' + face.size + 'px "Spline Sans Mono", ui-monospace, Menlo, monospace';
			x.textAlign = 'center';
			x.textBaseline = 'middle';
			x.fillStyle = color;
			x.fillText(String(bit), face.w / 2, face.h / 2 + face.size * 0.055);
			tileCache.set(id, c);
		}
		return c;
	}

	// Draws lines [{pts, closed, value, strong}] as digits and keeps them shuffling.
	// options: width, height (CSS px), ground (the opaque colour behind the digits),
	// colors {dim, strong, hot}, size (see digitSize), watch (element that must be on screen),
	// reveal {heightOf(x, y), level()} for digits that are covered above a level
	function binaryContours(canvas, lines, options) {
		const dpr = ratio();
		const W = options.width;
		const H = options.height;
		canvas.width = Math.round(W * dpr);
		canvas.height = Math.round(H * dpr);
		const ctx = canvas.getContext('2d');
		const colors = options.colors || { dim: css('--digit-dim'), strong: css('--digit'), hot: css('--digit-hot') };
		const FACES = facesAt(options.size || 1);
		const ground = options.ground || css('--navy');
		const glyphs = options.glyphs || placeGlyphs(lines, options);
		const count = glyphs.length;
		const tiles = [0, 1, 2, 3].map(i => tile(i > 1 ? colors.strong : colors.dim, ground, i % 2, FACES[i >> 1], dpr));
		// a digit that has just flipped is lit for a moment, so the eye catches the change
		const lit = [0, 1, 2, 3].map(i => tile(colors.hot, ground, i % 2, FACES[i >> 1], dpr));
		const place = new Float32Array(count * 4);
		const bits = new Uint8Array(count);
		const strong = new Uint8Array(count);
		const heights = options.reveal && new Float32Array(count);
		const hidden = new Uint8Array(count);
		const hot = new Uint8Array(count);
		const cooling = [];
		glyphs.forEach((g, i) => {
			place.set([Math.cos(g.angle) * dpr, Math.sin(g.angle) * dpr, g.x * dpr, g.y * dpr], i * 4);
			bits[i] = g.bit;
			strong[i] = g.strong ? 1 : 0;
			if (heights) heights[i] = options.reveal.heightOf(g.x, g.y);
		});

		ctx.fillStyle = ground;
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		const paint = i => {
			const j = i * 4;
			const face = FACES[strong[i]];
			ctx.setTransform(place[j], place[j + 1], -place[j + 1], place[j], place[j + 2], place[j + 3]);
			ctx.drawImage((hot[i] ? lit : tiles)[strong[i] * 2 + bits[i]], -face.w / 2, -face.h / 2, face.w, face.h);
		};
		// a caller that works in slices paints the digits itself
		function* fill() {
			for (let i = 0; i < count; i++) {
				if (!hidden[i]) paint(i);
				if (i % 400 === 399) yield;
			}
		}
		if (!options.later) drain(fill());
		// switches one digit off or back on, for words laid over the map
		const hide = (i, off) => {
			if (hidden[i] === +off) return;
			hidden[i] = +off;
			if (!off) return paint(i);
			const j = i * 4;
			const face = FACES[strong[i]];
			ctx.setTransform(place[j], place[j + 1], -place[j + 1], place[j], place[j + 2], place[j + 3]);
			ctx.fillStyle = ground;
			// a hair larger than the tile, to take its soft edge with it
			ctx.fillRect(-face.w / 2 - 0.25, -face.h / 2 - 0.25, face.w + 0.5, face.h + 0.5);
		};

		// 2.5% flip every 55 ms, and each stays lit for five ticks
		const tick = () => {
			if (cooling.length >= 5) {
				for (const i of cooling.shift()) {
					if (--hot[i] || hidden[i]) continue;
					paint(i);
				}
			}
			const fresh = [];
			cooling.push(fresh);
			const level = heights ? options.reveal.level() : Infinity;
			if (level === -Infinity) return;
			for (let n = Math.round(count * 0.05); n > 0; n--) {
				const i = Math.floor(Math.random() * count);
				if (hidden[i] || (heights && heights[i] > level)) continue;
				const bit = Math.random() < 0.5 ? 0 : 1;
				if (bit === bits[i]) continue;
				bits[i] = bit;
				hot[i]++;
				fresh.push(i);
				paint(i);
			}
		};
		const reset = () => {
			cooling.length = 0;
			hot.fill(0);
			glyphs.forEach((g, i) => {
				bits[i] = g.bit;
				if (!hidden[i]) paint(i);
			});
		};
		resets.add(reset);

		const watcher = new IntersectionObserver(entries => {
			if (entries[entries.length - 1].isIntersecting) live.add(tick);
			else live.delete(tick);
			wake();
		});
		watcher.observe(options.watch || canvas);

		return {
			glyphs,
			dpr,
			hide,
			fill,
			destroy() {
				watcher.disconnect();
				live.delete(tick);
				resets.delete(reset);
				wake();
			}
		};
	}
	kit.binaryContours = binaryContours;

	// redraw on a real size change only, one frame later
	function onResize(node, build, widthOnly) {
		let frame = 0;
		let size = '';
		new ResizeObserver(() => {
			const next = node.clientWidth + 'x' + (widthOnly ? 0 : node.clientHeight);
			if (next === size) return;
			size = next;
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(build);
		}).observe(node);
	}

	const fontsReady = () => Promise.all([
		document.fonts.load('500 6px "Spline Sans Mono"'),
		document.fonts.load('700 14px "Fuzzy Bubbles"'),
		document.fonts.ready
	]).catch(() => {});

	// ---------- Bridge: the map turns digital from the lowest ground up ----------

	// The words as a cut-out, their letters fattened, in a canvas just big enough for them.
	// x and y are its corner in device pixels, measured from the stage.
	function wordMask(span, origin, dpr) {
		const node = span.firstChild;
		if (!node) return null;
		const style = getComputedStyle(span);
		const size = parseFloat(style.fontSize);
		const halo = Math.min(size * 0.4, 28);
		const range = document.createRange();
		const words = [];
		for (const match of node.textContent.matchAll(/\S+/g)) {
			range.setStart(node, match.index);
			range.setEnd(node, match.index + match[0].length);
			const r = range.getClientRects()[0];
			if (r) words.push({ text: match[0], x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });
		}
		if (!words.length) return null;
		const x = Math.floor((Math.min(...words.map(w => w.x)) - halo) * dpr);
		const y = Math.floor((Math.min(...words.map(w => w.y)) - halo) * dpr);
		const canvas = document.createElement('canvas');
		canvas.width = Math.ceil((Math.max(...words.map(w => w.x + w.w)) + halo) * dpr) - x;
		canvas.height = Math.ceil((Math.max(...words.map(w => w.y + w.h)) + halo) * dpr) - y;
		const ctx = canvas.getContext('2d');
		ctx.setTransform(dpr, 0, 0, dpr, -x, -y);
		ctx.font = style.fontStyle + ' ' + style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
		if (style.letterSpacing && style.letterSpacing !== 'normal') ctx.letterSpacing = style.letterSpacing;
		ctx.lineJoin = ctx.lineCap = 'round';
		// the stroke straddles the letter, so this leaves half of it clear all round
		ctx.lineWidth = halo;
		for (const word of words) {
			const m = ctx.measureText(word.text);
			const up = m.fontBoundingBoxAscent || size * 0.8;
			const down = m.fontBoundingBoxDescent || size * 0.2;
			const base = word.y + (word.h - up - down) / 2 + up;
			ctx.strokeText(word.text, word.x, base);
			ctx.fillText(word.text, word.x, base);
		}
		// read once per build, to know which digits the words cover
		const alpha = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
		const covers = (px, py) => {
			const i = Math.round(px * dpr) - x;
			const j = Math.round(py * dpr) - y;
			return i >= 0 && j >= 0 && i < canvas.width && j < canvas.height && alpha[(j * canvas.width + i) * 4 + 3] > 127;
		};
		return { canvas, x, y, covers };
	}

	// rubs the mask out of whatever is on ctx, as far right as "to" (device pixels)
	function cutOut(ctx, mask, to) {
		if (!mask) return;
		const width = Math.min(mask.canvas.width, to - mask.x);
		if (width <= 0) return;
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalCompositeOperation = 'destination-out';
		ctx.drawImage(mask.canvas, 0, 0, width, mask.canvas.height, mask.x, mask.y, width, mask.canvas.height);
		ctx.restore();
	}

	function startBridge(data) {
		const section = $('.bridge');
		const stage = $('.bridge-stage');
		const canvas = $('.bridge-map');
		// paper and the orange front sit on their own canvas over the digits
		const cover = $('.bridge-paper');
		const ctx = cover.getContext('2d');
		const textA = $('.bridge-a');
		const textB = $('.bridge-b');
		const readout = $('.bridge-readout');
		let view = null;
		// the flat map as the camphike left it, then with the first words cut out, then both
		let plain = null;
		let open = null;
		let written = null;
		let masks = [null, null];
		let writing = [];
		let off = 0;
		let from = 0;
		let span = 0;
		let lead = [0, 0];
		let colors = {};
		let binary = null;
		let sorted = null;
		let level = -Infinity;
		let near = false;
		let queued = false;
		let job = null;
		let W = 0;
		let H = 0;
		const scrub = () => root.classList.contains('is-scrub');

		function release() {
			if (job) job.dead = true;
			job = null;
			if (binary) binary.destroy();
			for (const c of [plain, open, written, masks[0] && masks[0].canvas, masks[1] && masks[1].canvas]) if (c) c.width = c.height = 0;
			binary = plain = open = written = view = null;
			masks = [null, null];
			canvas.width = canvas.height = cover.width = cover.height = 0;
			level = -Infinity;
		}

		function build() {
			release();
			if (!near) return;
			W = canvas.clientWidth;
			H = canvas.clientHeight;
			if (!W || !H) return;
			job = kit.sliced(prepare(), draw);
			// jumped straight here: nothing to do but finish now
			if (section.getBoundingClientRect().top < innerHeight && section.getBoundingClientRect().bottom > 0) job.finish();
		}

		// everything the bridge needs, in steps small enough to fit between frames
		function* prepare() {
			const dpr = ratio();
			view = kit.trek.flatView(data, W, H);
			yield;
			sorted = Float32Array.from(view.sub.v).sort();
			yield;
			// the flat map's own levels, so each green line becomes its own line of digits
			const lines = yield* view.lineSteps(100);
			const options = { width: W, height: H, ground: css('--navy'), watch: stage, later: true, size: mapDigitSize(W) };
			options.glyphs = yield* glyphSteps(lines, options);
			options.reveal = scrub() ? { heightOf: view.heightAt, level: () => level } : null;
			yield;
			binary = binaryContours(canvas, lines, options);
			yield* binary.fill();
			if (!scrub()) return;
			yield;

			cover.width = canvas.width;
			cover.height = canvas.height;
			const origin = stage.getBoundingClientRect();
			masks = [wordMask(textA, origin, dpr), null];
			yield;
			masks[1] = wordMask(textB, stage.getBoundingClientRect(), dpr);
			yield;
			const first = textA.getBoundingClientRect();
			lead = [first.left - origin.left, first.width];
			const box = textB.getBoundingClientRect();
			from = box.left - origin.left;
			span = box.width;
			colors = { ground: css('--paper'), front: css('--trail') };

			const sheet = () => {
				const c = document.createElement('canvas');
				c.width = canvas.width;
				c.height = canvas.height;
				return c;
			};
			plain = sheet();
			const x = plain.getContext('2d');
			x.scale(dpr, dpr);
			yield* kit.trek.paintSteps(x, view, lines);
			yield;
			open = sheet();
			const z = open.getContext('2d');
			z.drawImage(plain, 0, 0);
			cutOut(z, masks[0], Infinity);
			yield;
			written = sheet();
			const y = written.getContext('2d');
			y.drawImage(open, 0, 0);
			cutOut(y, masks[1], Infinity);

			yield;
			// digits under the first words stay off; those under the second go as it is written
			writing = [];
			off = 0;
			binary.glyphs.forEach((g, i) => {
				if (masks[0] && masks[0].covers(g.x, g.y)) binary.hide(i, true);
				else if (masks[1] && masks[1].covers(g.x, g.y)) writing.push(i);
			});
			writing.sort((a, b) => binary.glyphs[a].x - binary.glyphs[b].x);
		}

		function draw() {
			queued = false;
			if (!scrub()) return;
			const r = section.getBoundingClientRect();
			if (job && !job.done) {
				// on screen before the idle work is through
				if (r.top > 0 || r.bottom <= 0) return;
				job.finish();
				return;
			}
			if (!job || !written) return;
			const p = clamp(-r.top / Math.max(1, r.height - H), 0, 1);
			const f = ramp(p, 0.26, 0.86);
			level = f <= 0 ? -Infinity : f >= 1 ? Infinity : sorted[Math.floor(f * (sorted.length - 1))];
			const d = binary.dpr;

			// both halves of the sentence are written in, and each clearing in the map
			// opens exactly as far as the writing has got
			const a = ramp(p, 0.07, 0.22);
			textA.style.clipPath = a < 1 ? 'inset(-0.2em ' + ((1 - a) * 100).toFixed(1) + '% -0.3em -0.2em)' : '';
			textA.style.visibility = a > 0 ? '' : 'hidden';
			const b = ramp(p, 0.58, 0.78);
			textB.style.clipPath = b < 1 ? 'inset(-0.2em ' + ((1 - b) * 100).toFixed(1) + '% -0.3em -0.2em)' : '';
			textB.style.visibility = b > 0 ? '' : 'hidden';
			const edge = b <= 0 ? -Infinity : b >= 1 ? Infinity : from + span * b;
			while (off < writing.length && binary.glyphs[writing[off]].x < edge) binary.hide(writing[off++], true);
			while (off > 0 && binary.glyphs[writing[off - 1]].x >= edge) binary.hide(writing[--off], false);

			const w = cover.width;
			const h = cover.height;
			const split = Math.round(clamp(edge * d, 0, w));
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.globalCompositeOperation = 'source-over';
			ctx.clearRect(0, 0, w, h);
			if (f < 1) {
				let above = null;
				if (f > 0) {
					// paper survives only above the rising level
					const lines = contour(view.sub, level, true);
					above = new Path2D();
					const front = new Path2D();
					const mx = view.sub.cols - 1.01;
					const my = view.sub.rows - 1.01;
					for (const { pts } of lines) {
						const n = pts.length;
						const px = i => view.left + pts[i] * view.cw;
						const py = i => view.top + pts[i + 1] * view.ch;
						above.moveTo(px(0), py(0));
						front.moveTo(px(0), py(0));
						for (let i = 2; i <= n; i += 2) {
							const a = i % n;
							const b = i - 2;
							above.lineTo(px(a), py(a));
							// skip the runs that only follow the edge of the grid
							const edge = (pts[a] < 0.01 && pts[b] < 0.01) || (pts[a] > mx && pts[b] > mx) || (pts[a + 1] < 0.01 && pts[b + 1] < 0.01) || (pts[a + 1] > my && pts[b + 1] > my);
							front[edge ? 'moveTo' : 'lineTo'](px(a), py(a));
						}
						above.closePath();
					}
					// the orange line goes down first and alone, so the words can be cut from it
					ctx.save();
					ctx.scale(d, d);
					ctx.strokeStyle = colors.front;
					ctx.lineWidth = 2;
					ctx.lineJoin = 'round';
					ctx.stroke(front);
					ctx.restore();
					cutOut(ctx, masks[0], Infinity);
					cutOut(ctx, masks[1], split);
				}
				// then lines and ground are slid in underneath it
				ctx.save();
				if (above) {
					ctx.scale(d, d);
					ctx.clip(above);
					ctx.setTransform(1, 0, 0, 1, 0, 0);
				}
				ctx.globalCompositeOperation = 'destination-over';
				if (a < 1) {
					const reach = a <= 0 ? 0 : Math.round(clamp((lead[0] + lead[1] * a) * d, 0, w));
					if (reach > 0) ctx.drawImage(open, 0, 0, reach, h, 0, 0, reach, h);
					if (reach < w) ctx.drawImage(plain, reach, 0, w - reach, h, reach, 0, w - reach, h);
				} else {
					if (split > 0) ctx.drawImage(written, 0, 0, split, h, 0, 0, split, h);
					if (split < w) ctx.drawImage(open, split, 0, w - split, h, split, 0, w - split, h);
				}
				ctx.fillStyle = colors.ground;
				ctx.fillRect(0, 0, w, h);
				ctx.restore();
			}
			section.classList.toggle('is-tech', f > 0.5);
			const showing = f > 0 && f < 1;
			readout.style.visibility = showing ? 'visible' : 'hidden';
			if (showing) {
				const m = Math.round(level);
				readout.textContent = 'below ' + metres(m) + '  ' + m.toString(2);
			}
		}

		const request = () => {
			if (queued || !near) return;
			queued = true;
			requestAnimationFrame(draw);
		};
		addEventListener('scroll', request, { passive: true });
		// full-screen bitmaps are only held while this or the camphike before it is close
		const close = new Map();
		const watch = new IntersectionObserver(entries => {
			for (const entry of entries) close.set(entry.target, entry.isIntersecting);
			const next = [...close.values()].includes(true);
			if (next === near) return;
			near = next;
			if (near) build();
			else release();
		}, { rootMargin: '100% 0px' });
		watch.observe(section);
		watch.observe($('.jungle'));
		onResize(canvas.parentElement, () => near && build());
		// a face that arrives late changes the shape of the words
		if (document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => near && scrub() && build());
	}

	const svgNode = (name, attrs) => {
		const node = document.createElementNS('http://www.w3.org/2000/svg', name);
		for (const key in attrs) node.setAttribute(key, attrs[key]);
		return node;
	};

	// ---------- Closing: contours drawn on the left, digital on the right ----------

	// cuts the corners of a flat [x, y, ...] line: the map's squares show at this size
	const rounded = (p, closed) => {
		const n = p.length;
		const out = closed ? [] : [p[0], p[1]];
		for (let i = 0; i < (closed ? n : n - 2); i += 2) {
			const [x, y, u, v] = [p[i], p[i + 1], p[(i + 2) % n], p[(i + 3) % n]];
			out.push(x * 0.75 + u * 0.25, y * 0.75 + v * 0.25, x * 0.25 + u * 0.75, y * 0.25 + v * 0.75);
		}
		if (!closed) out.push(p[n - 2], p[n - 1]);
		return out;
	};

	// Kuala Lumpur, where the path has got to: the hills drawn on the left, the lowland in digits
	// on the right. The data is a strip of ground laid along the page, so north is not up. The
	// strong line is 48 m, which runs from the left edge past the middle without a break.
	function startClosing(data) {
		// the closing has its own neutral palette, so read it from the section
		const tone = name => getComputedStyle($('.closing')).getPropertyValue(name).trim();
		const canvas = $('.closing-band');
		const full = upsample(data.grid, data.cols, data.rows);
		const LEVEL = 48;
		const AROUND = [8, 14, 22, 33, 70, 100, 150, 220];
		// km: how much of the strip a wide screen and a phone show
		const WIDE = 38;
		const NARROW = 34;
		const cell = data.cell / 2;
		const across = cell * (full.cols - 1);
		const MIDDLE = cell * (full.rows - 1) / 2;
		// the tech half's navy, light enough to tell from the black text
		const DIGITS = '#2450A8';
		const PALE_DIGITS = '#A9BBE0';
		const LIT_DIGITS = '#101F42';
		// the piece that stays in view the longest
		const seen = line => line.pts.reduce((sum, v, i) => sum + (i % 2 && Math.abs(v * cell - MIDDLE) < WIDE * 0.13 ? 1 : 0), 0);
		const main = contour(full, LEVEL, false).sort((a, b) => seen(b) - seen(a))[0];
		if (!main) return;
		const around = AROUND.flatMap(level => contour(full, level, false)
			// no specks
			.filter(line => !line.closed || line.pts.length > 50).map(line => ({ ...line, value: level })));
		const lines = svgNode('svg', { class: 'closing-lines' });
		canvas.after(lines);
		let binary = null;

		function build() {
			const W = canvas.clientWidth;
			const H = canvas.clientHeight;
			if (!W || !H) return;
			const wide = W < 700 ? NARROW : WIDE;
			const scale = W / wide;
			// very wide: a little to the right, so the green loop stays clear of the trail
			const west = (across - wide) / 2 - 1.6 * clamp((W - 1440) / 480, 0, 1);
			// phones: the light lines start clear of the trail down the edge
			const margin = W < 700 ? 24 : -20;
			const pixels = line => rounded(rounded(toPixels(line, -west * scale, H / 2 - MIDDLE * scale, cell * scale, cell * scale), line.closed), line.closed);
			const inside = (x, y) => x > -20 && x < W + 20 && y >= 0 && y <= H;
			// the stretch of the main line on screen, from the left edge to the right
			let pts = pixels(main);
			const count = pts.length / 2;
			let best = [0, 0];
			for (let i = 0, from = -1; i <= count; i++) {
				const on = i < count && inside(pts[i * 2], pts[i * 2 + 1]);
				if (on && from < 0) from = i;
				if (!on && from >= 0) {
					if (i - from > best[1] - best[0]) best = [from, i];
					from = -1;
				}
			}
			pts = pts.slice(best[0] * 2, best[1] * 2);
			if (pts.length < 4) return;
			if (pts[0] > pts[pts.length - 2]) pts = pts.flatMap((v, i) => (i % 2 ? [] : [[v, pts[i + 1]]])).reverse().flat();
			// a line up to the middle, digits from there on
			let cut = 0;
			while (cut < pts.length - 2 && pts[cut] < W / 2) cut += 2;
			const run = [];
			for (let i = 0; i <= cut; i += 2) run.push([pts[i], pts[i + 1]]);
			const right = [{ pts: pts.slice(cut), closed: false, value: LEVEL, strong: true }];
			// the lighter lines change over at the middle too, each at the very point it crosses
			let drawn = '';
			const M = W / 2;
			const draw = p => {
				for (let i = 0; i < p.length; i += 2) drawn += (i ? 'L' : 'M') + p[i].toFixed(1) + ' ' + p[i + 1].toFixed(1);
			};
			for (const line of around) {
				const p = pixels(line);
				if (line.closed) p.push(p[0], p[1]);
				let part = [];
				let crossed = false;
				const flush = (side, cross) => {
					if (part.length > 2) {
						if (side) right.push({ pts: part, closed: false, value: line.value, joins: [crossed, cross] });
						else draw(part);
					}
					part = [];
					crossed = cross;
				};
				for (let i = 0; i < p.length; i += 2) {
					const [x, y] = [p[i], p[i + 1]];
					const was = part.length && part[part.length - 2] > M;
					if (!inside(x, y) || x < margin) {
						flush(was, false);
						continue;
					}
					if (part.length && was !== x > M) {
						const [u, v] = part.slice(-2);
						const at = [M, v + (y - v) * (M - u) / (x - u || 1)];
						part.push(...at);
						flush(was, true);
						part.push(...at);
					}
					part.push(x, y);
				}
				flush(part.length && part[part.length - 2] > M, false);
			}
			const size = { width: W, height: H, minGlyphs: 1, size: digitSize(W) };
			const glyphs = placeGlyphs(right, size);
			// the line goes on until it touches the first digit
			const first = glyphs.reduce((a, g) => (g.strong && (!a || g.slot < a.slot) ? g : a), null);
			if (first) {
				const [x, y] = run[run.length - 1];
				const away = Math.hypot(x - first.x, y - first.y);
				const edge = 2.5 * size.size;
				if (away > edge) run.push([first.x + (x - first.x) * edge / away, first.y + (y - first.y) * edge / away]);
			}
			// every light line carries on until it touches its own first digit, so none of them breaks
			right.forEach((line, index) => {
				if (!line.joins) return;
				const own = glyphs.filter(g => g.line === index);
				for (const end of [0, 1]) {
					if (!line.joins[end]) continue;
					const p = [];
					for (let i = 0; i < line.pts.length; i += 2) p.push([line.pts[i], line.pts[i + 1]]);
					if (end) p.reverse();
					const next = own.reduce((a, g) => (!a || (end ? g.slot > a.slot : g.slot < a.slot) ? g : a), null);
					const path = [...p[0]];
					// no room for its digits near the middle: it ends there, and does not run on among the others
					if (!next || Math.hypot(next.x - p[0][0], next.y - p[0][1]) > 6 * size.size) continue;
					for (let i = 1; i < p.length; i++) {
						const [a, b] = [p[i - 1], p[i]];
						const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
						// how far along this piece the digit sits, if it is on it
						const t = next ? ((next.x - a[0]) * (b[0] - a[0]) + (next.y - a[1]) * (b[1] - a[1])) / (length * length) : 2;
						const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
						if (next && t >= 0 && t <= 1 && Math.hypot(q[0] - next.x, q[1] - next.y) < 1) {
							const stop = Math.max(0, t - 2.1 * size.size / length);
							path.push(a[0] + (b[0] - a[0]) * stop, a[1] + (b[1] - a[1]) * stop);
							break;
						}
						path.push(...b);
					}
					draw(path);
				}
			});
			lines.replaceChildren(svgNode('path', { d: drawn }));
			if (binary) binary.destroy();
			binary = binaryContours(canvas, right, {
				...size, glyphs, ground: tone('--paper'),
				colors: { dim: PALE_DIGITS, strong: DIGITS, hot: LIT_DIGITS }
			});
			// home-trail.js draws this part, and uncovers the rest with it
			canvas.contourRun = run;
			document.dispatchEvent(new CustomEvent('closing:contour'));
		}
		onResize(canvas, build);
	}

	kit.startTech = () => {
		const failed = error => console.error(error);
		fontsReady().then(() => {
			kit.tnbyy.then(startBridge).catch(failed);
			kit.loadJson('/resources/home/kuala-lumpur.json').then(startClosing).catch(failed);
		});
		// without the map data the bridge stays as its two sentences
		kit.tnbyy.catch(() => $('.bridge').classList.add('no-map'));
	};
})();
