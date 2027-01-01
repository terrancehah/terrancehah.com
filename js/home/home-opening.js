(function () {
	'use strict';

	// ---------- Pure geometry (also loaded by the node check) ----------

	// Catmull-Rom, 2x in both directions, so contours bend instead of faceting
	function upsample(grid, cols, rows) {
		const W = (cols - 1) * 2 + 1;
		const H = (rows - 1) * 2 + 1;
		const mid = (a, b, c, d) => (9 * (b + c) - a - d) / 16;
		const wide = new Float32Array(W * rows);
		for (let y = 0; y < rows; y++) {
			const at = x => grid[y * cols + Math.max(0, Math.min(cols - 1, x))];
			for (let x = 0; x < cols; x++) {
				wide[y * W + x * 2] = at(x);
				if (x < cols - 1) wide[y * W + x * 2 + 1] = mid(at(x - 1), at(x), at(x + 1), at(x + 2));
			}
		}
		const out = new Float32Array(W * H);
		for (let x = 0; x < W; x++) {
			const at = y => wide[Math.max(0, Math.min(rows - 1, y)) * W + x];
			for (let y = 0; y < rows; y++) {
				out[y * 2 * W + x] = at(y);
				if (y < rows - 1) out[(y * 2 + 1) * W + x] = mid(at(y - 1), at(y), at(y + 1), at(y + 2));
			}
		}
		return { v: out, cols: W, rows: H };
	}

	// Marching squares with directed segments (higher ground always on the same side),
	// so chains stitch without searching and signed area gives the region's true area.
	// closed=true pads with a very low ring, so every region closes, including at the edges.
	let scratch = null;
	function contour(g, level, closed) {
		const pad = closed ? 1 : 0;
		const W = g.cols + pad * 2;
		const H = g.rows + pad * 2;
		const size = W * H * 2;
		if (!scratch || scratch.next.length < size) {
			scratch = { next: new Int32Array(size).fill(-1), has: new Uint8Array(size), px: new Float32Array(size), py: new Float32Array(size) };
		}
		const { next, has, px, py } = scratch;
		const val = (x, y) => {
			const i = x - pad;
			const j = y - pad;
			return i < 0 || j < 0 || i >= g.cols || j >= g.rows ? -1e9 : g.v[j * g.cols + i];
		};
		const starts = [];
		const point = (id, x0, y0, a, x1, y1, b) => {
			const t = (level - a) / (b - a);
			px[id] = x0 + (x1 - x0) * t - pad;
			py[id] = y0 + (y1 - y0) * t - pad;
		};
		const ids = [0, 0, 0, 0];
		const vals = [0, 0, 0, 0];
		for (let y = 0; y < H - 1; y++) {
			for (let x = 0; x < W - 1; x++) {
				vals[0] = val(x, y);
				vals[1] = val(x + 1, y);
				vals[2] = val(x + 1, y + 1);
				vals[3] = val(x, y + 1);
				const code = (vals[0] > level) + (vals[1] > level) * 2 + (vals[2] > level) * 4 + (vals[3] > level) * 8;
				if (code === 0 || code === 15) continue;
				ids[0] = (y * W + x) * 2;
				ids[1] = (y * W + x + 1) * 2 + 1;
				ids[2] = ((y + 1) * W + x) * 2;
				ids[3] = (y * W + x) * 2 + 1;
				point(ids[0], x, y, vals[0], x + 1, y, vals[1]);
				point(ids[1], x + 1, y, vals[1], x + 1, y + 1, vals[2]);
				point(ids[2], x, y + 1, vals[3], x + 1, y + 1, vals[2]);
				point(ids[3], x, y, vals[0], x, y + 1, vals[3]);
				const saddle = code === 5 || code === 10;
				const joined = saddle && (vals[0] + vals[1] + vals[2] + vals[3]) / 4 > level;
				const step = saddle && !joined ? 3 : 1;
				for (let e = 0; e < 4; e++) {
					// an "exit" edge goes from above to below, walking the cell clockwise
					if (!(vals[e] > level && vals[(e + 1) % 4] <= level)) continue;
					let to = -1;
					for (let k = 1; k < 4 && to < 0; k++) {
						const f = (e + k * step) % 4;
						if (vals[f] <= level && vals[(f + 1) % 4] > level) to = f;
					}
					next[ids[e]] = ids[to];
					has[ids[to]] = 1;
					starts.push(ids[e]);
				}
			}
		}
		const lines = [];
		const walk = start => {
			const pts = [];
			let id = start;
			let loop = false;
			for (;;) {
				pts.push(px[id], py[id]);
				const n = next[id];
				if (n < 0) break;
				next[id] = -1;
				if (n === start) {
					loop = true;
					break;
				}
				id = n;
			}
			lines.push({ pts, closed: loop });
		};
		// open chains first (nothing leads into their start), then loops
		for (const s of starts) if (!has[s] && next[s] >= 0) walk(s);
		for (const s of starts) if (next[s] >= 0) walk(s);
		// chain ends are only ever targets, so wipe every flag for the next pass
		has.fill(0, 0, size);
		return lines;
	}

	function regionArea(lines) {
		let sum = 0;
		for (const { pts } of lines) {
			for (let i = 0; i < pts.length; i += 2) {
				const j = (i + 2) % pts.length;
				sum += pts[i] * pts[j + 1] - pts[j] * pts[i + 1];
			}
		}
		return sum / 2;
	}

	// the gate's surveyed height; the satellite data reads a few metres low
	const GATE_HEIGHT = 1866;

	// The 30 m data rounds off the summit (ends near 4,028 m), so ease the last points
	// up to the surveyed height instead of spiking at the final one
	function liftSummit(profile, height, count) {
		const from = profile.length - 1 - count;
		return profile.map(([km, m], i) => {
			const t = Math.max(0, (i - from) / count);
			// a blend towards the summit can never overshoot it, unlike adding the difference
			return [km, m + (height - m) * t * t + (GATE_HEIGHT - profile[0][1]) * Math.max(0, 1 - i / 8)];
		});
	}

	const firstAbove = (prof, m) => (prof.find(p => p[1] >= m) || prof[prof.length - 1])[0];

	// where a distance walked along the profile falls on the [lat, lon] trail
	function onTrail(trail, km, length) {
		const K = Math.cos(6.07 * Math.PI / 180);
		const run = [0];
		for (let i = 1; i < trail.length; i++) run.push(run[i - 1] + Math.hypot(trail[i][0] - trail[i - 1][0], (trail[i][1] - trail[i - 1][1]) * K));
		const want = km / length * run[run.length - 1];
		let i = 1;
		while (i < trail.length - 1 && run[i] < want) i++;
		const t = (want - run[i - 1]) / (run[i] - run[i - 1] || 1);
		return [0, 1].map(j => trail[i - 1][j] + (trail[i][j] - trail[i - 1][j]) * t);
	}

	const geo = { upsample, contour, regionArea, liftSummit, firstAbove, onTrail };
	// one namespace so the later scripts reuse these helpers
	const kit = globalThis.Draft = { geo };
	if (typeof document === 'undefined') {
		globalThis.DraftGeo = geo;
		return;
	}

	// ---------- Page ----------

	const $ = s => document.querySelector(s);
	const root = document.documentElement;
	const css = name => getComputedStyle(root).getPropertyValue(name).trim();
	const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
	const ramp = (v, a, b) => clamp((v - a) / (b - a), 0, 1);
	const metres = m => Math.round(m).toLocaleString('en-US') + ' m';
	const SUMMIT = [6.0753, 116.5586];
	const SUMMIT_HEIGHT = 4095.2;
	const NS = 'http://www.w3.org/2000/svg';
	function el(name, attrs, parent, text) {
		const node = document.createElementNS(NS, name);
		for (const key in attrs) node.setAttribute(key, attrs[key]);
		if (text !== undefined) node.textContent = text;
		if (parent) parent.appendChild(node);
		return node;
	}
	const loadJson = url => fetch(url).then(r => {
		if (!r.ok) throw new Error(url + ' ' + r.status);
		return r.json();
	});

	// the phone's toolbar slides away on scroll: how tall the page is without it, and how much it covers.
	// `vh` is the tall size and never changes while scrolling, unlike innerHeight
	let probes = null;
	const view = () => {
		if (!probes) {
			probes = ['100vh', '100svh'].map(height => {
				const node = document.createElement('div');
				node.style.cssText = 'position:absolute;left:0;top:0;width:0;visibility:hidden;pointer-events:none;height:100vh;height:' + height;
				document.body.appendChild(node);
				return node;
			});
		}
		const [tall, short] = probes.map(node => node.offsetHeight);
		return { tall, bar: Math.max(0, tall - short) };
	};

	Object.assign(kit, { $, css, clamp, ramp, metres, el, loadJson, view, SUMMIT, SUMMIT_HEIGHT });

	// ---------- Opening map ----------

	function startMap(data) {
		// scroll position where the tilted relief has become the flat map
		const FLAT = 0.34;
		const DEG = Math.PI / 180;
		// degrees from straight down; a mouse drag may move it between these
		const PITCH = 75 * DEG;
		const PITCH_MIN = 50 * DEG;
		const PITCH_MAX = 78 * DEG;
		const YAW = -25 * DEG;
		// height exaggeration: 1 is true to scale
		const RISE = 1;
		// thickness of the round base, px
		const BASE = 14;
		// screens of scroll before the map lies down: the intro, the flight, and the mountain standing still
		const HELLO = 1;
		const FLIGHT = 3.9;
		const STAND = 0.6;
		const flight = kit.startFlight(data.land, geo);
		// 0 to 1: how far the camera has come down from the map of Malaysia to the mountain
		let down = 1;
		const canvas = $('.map');
		const ctx = canvas.getContext('2d');
		const sheet = $('.sheet');
		const section = $('.opening');
		const intro = $('.sheet .intro');
		const brand = $('.sheet .brand');
		const nav = $('.sheet .top-nav');
		const header = $('.sheet .top');
		const caption = $('.summit figcaption');
		const readout = $('.readout');
		const photo = $('.summit-photo');
		const full = upsample(data.grid, data.cols, data.rows);
		const climbed = liftSummit(data.profile, SUMMIT_HEIGHT, 16);
		const campAt = onTrail(data.trail, firstAbove(climbed, 3270), climbed[climbed.length - 1][0]);
		const { north, south, east, west } = data.bounds;
		// finer heights (about 60 m) around the summit bring out its granite peaks,
		// easing into the coarse grid over 300 m so no seam shows
		const fine = data.fine;
		if (fine) {
			for (let j = 0; j < full.rows; j++) {
				const v = (fine.north - (north - j / (full.rows - 1) * (north - south))) / fine.step;
				for (let i = 0; i < full.cols; i++) {
					const u = (west + i / (full.cols - 1) * (east - west) - fine.west) / fine.step;
					const margin = Math.min(u, fine.cols - 1 - u, v, fine.rows - 1 - v) * fine.step * 110574;
					if (margin <= 0) continue;
					const x = Math.floor(u);
					const y = Math.floor(v);
					const at = (a, b) => fine.grid[b * fine.cols + a];
					const top = at(x, y) + (at(x + 1, y) - at(x, y)) * (u - x);
					const low = at(x, y + 1) + (at(x + 1, y + 1) - at(x, y + 1)) * (u - x);
					const w = ramp(margin, 0, 300);
					full.v[j * full.cols + i] += (top + (low - top) * (v - y) - full.v[j * full.cols + i]) * w * w * (3 - 2 * w);
				}
			}
		}
		// the data rounds off Low's Peak: blend the cells next to it up to the surveyed height
		const peakX = Math.round((SUMMIT[1] - west) / (east - west) * (full.cols - 1));
		const peakY = Math.round((north - SUMMIT[0]) / (north - south) * (full.rows - 1));
		for (let y = -3; y <= 3; y++) {
			for (let x = -3; x <= 3; x++) {
				const near = 1 - (x * x + y * y) / 9;
				const i = (peakY + y) * full.cols + peakX + x;
				if (near > 0) full.v[i] += (SUMMIT_HEIGHT - full.v[i]) * near * near;
			}
		}
		const K = Math.cos(6.07 * Math.PI / 180);
		const color = {};
		for (const n of ['paper', 'contour', 'contour-index', 'ink', 'muted', 'trail', 'trail-dark', 'night']) color[n] = css('--' + n);

		let W = 0;
		let H = 0;
		let dpr = 1;
		let s = 1;
		let ox = 0;
		let oy = 0;
		let sub = null;
		let sorted = null;
		let relief = null;
		let born = null;
		let last = 0;
		let frame = 0;
		// the reader's turn of the model; `home` is the full turn it unwinds to on scroll
		let spin = YAW;
		let home = 0;
		let tip = PITCH;
		let velocity = 0;
		let turned = false;
		// the slow turn: how far it has eased in, and when a hand last let go
		let spinGain = 0;
		let touched = -1e9;
		const still = matchMedia('(prefers-reduced-motion: reduce)');
		let drag = null;
		let turn = null;
		let hint = null;
		// the named places: summit, gate, Panalaban (in the order labels are placed)
		let places = [];
		let layers = {};
		let headerPoints = [];
		let visible = true;
		let queued = false;
		// the model's sheets, drawn by the graphics chip where there is one
		let sheets = root.classList.contains('is-scrub') && kit.glSheets ? kit.glSheets(full, () => {
			sheets = null;
			build();
		}) : null;

		const project = (lat, lon) => [ox + (lon - west) * K * s, oy + (north - lat) * s];
		const cellW = () => (east - west) * K * s / (full.cols - 1);
		const cellH = () => (north - south) * s / (full.rows - 1);

		function layer() {
			const c = document.createElement('canvas');
			c.width = canvas.width;
			c.height = canvas.height;
			const x = c.getContext('2d');
			x.scale(dpr, dpr);
			return [c, x];
		}

		// grid-part units -> flat map pixels
		const screen = (x, y, g = sub) => [ox + (g.x0 + x) * cellW(), oy + (g.y0 + y) * cellH()];

		function gridPart(x0, y0, x1, y1) {
			const g = { x0, y0, cols: x1 - x0 + 1, rows: y1 - y0 + 1, v: new Float32Array((x1 - x0 + 1) * (y1 - y0 + 1)) };
			for (let y = 0; y < g.rows; y++) g.v.set(full.v.subarray((y0 + y) * full.cols + x0, (y0 + y) * full.cols + x0 + g.cols), y * g.cols);
			return g;
		}

		function addLine(path, line, g) {
			const cw = cellW();
			const ch = cellH();
			const [x0, y0] = screen(0, 0, g);
			const p = line.pts;
			path.moveTo(x0 + p[0] * cw, y0 + p[1] * ch);
			for (let i = 2; i < p.length; i += 2) path.lineTo(x0 + p[i] * cw, y0 + p[i + 1] * ch);
			if (line.closed) path.closePath();
		}

		// actual extent of the intro's lines of text, not of its boxes
		function textRect() {
			const a = sheet.getBoundingClientRect();
			let right = 0;
			let top = Infinity;
			let bottom = 0;
			for (const node of intro.children) {
				const range = document.createRange();
				range.selectNodeContents(node);
				for (const r of range.getClientRects()) {
					right = Math.max(right, r.right - a.left);
					top = Math.min(top, r.top - a.top);
					bottom = Math.max(bottom, r.bottom - a.top);
				}
			}
			return { x: 0, y: top, w: right + 8, h: bottom - top };
		}

		const hits = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

		function build() {
			W = sheet.clientWidth;
			H = sheet.clientHeight;
			if (!W || !H) return;
			// measure the header where it rests; draw() moves it back
			header.style.transform = '';
			dpr = Math.min(window.devicePixelRatio || 1, 2);
			canvas.width = Math.round(W * dpr);
			canvas.height = Math.round(H * dpr);

			// uniform scale that puts the summit on its focus point and never uncovers an edge
			const narrow = W < 700;
			const scrubbed = root.classList.contains('is-scrub');
			const text = textRect();
			const fx = narrow ? 0.55 : 0.68;
			// on phones the intro is on top: the still map keeps its summit below it
			const fy = !narrow ? 0.4 : scrubbed ? 0.3 : clamp((text.y + text.h + 90) / H, 0.3, 0.75);
			const wx = (SUMMIT[1] - west) * K;
			const wy = north - SUMMIT[0];
			const ww = (east - west) * K;
			const wh = north - south;
			s = Math.max(fx * W / wx, (1 - fx) * W / (ww - wx), fy * H / wy, (1 - fy) * H / (wh - wy));
			ox = fx * W - wx * s;
			oy = fy * H - wy * s;

			// only the part of the grid on screen is ever processed
			const cw = cellW();
			const ch = cellH();
			const x0 = clamp(Math.floor(-ox / cw), 0, full.cols - 2);
			const x1 = clamp(Math.ceil((W - ox) / cw), 1, full.cols - 1);
			const y0 = clamp(Math.floor(-oy / ch), 0, full.rows - 2);
			const y1 = clamp(Math.ceil((H - oy) / ch), 1, full.rows - 1);
			sub = gridPart(x0, y0, x1, y1);
			sorted = Float32Array.from(sub.v).sort();

			const head = brand.parentElement.getBoundingClientRect();
			const occupied = [text, { x: 0, y: 0, w: W, h: head.height + 4 }];
			// keep ticks and labels out of the corner where the live readout appears
			if (root.classList.contains('is-scrub')) occupied.push({ x: W - 180, y: H - kit.view().bar - 60, w: 180, h: 60 });

			const [baseC, base] = layer();
			const [whiteC, white] = layer();
			const [marksC, marks] = layer();
			const [overC, over] = layer();
			base.fillStyle = color.paper;
			base.fillRect(0, 0, W, H);

			const indexLines = [];
			const thin = new Path2D();
			const thick = new Path2D();
			for (let level = Math.ceil(sorted[0] / 100) * 100; level < sorted[sorted.length - 1]; level += 100) {
				const lines = contour(sub, level, false);
				for (const line of lines) addLine(level % 500 ? thin : thick, line);
				if (level % 500 === 0) indexLines.unshift({ level, lines });
			}
			base.strokeStyle = color.contour;
			base.lineWidth = 0.8;
			base.stroke(thin);
			base.strokeStyle = color['contour-index'];
			base.lineWidth = 1.3;
			base.stroke(thick);
			white.strokeStyle = '#fff';
			white.lineWidth = 0.8;
			white.stroke(thin);
			white.lineWidth = 1.4;
			white.stroke(thick);

			over.font = '400 13px "Spline Sans Mono", ui-monospace, monospace';
			over.textBaseline = 'middle';
			over.lineJoin = 'round';
			const label = (str, x, y, fill) => {
				over.lineWidth = 4;
				over.strokeStyle = color.paper;
				over.strokeText(str, x, y);
				over.fillStyle = fill;
				over.fillText(str, x, y);
			};
			// a label is drawn only if it fits on screen, clear of everything placed before it
			const fits = box => box.x >= 4 && box.y >= 4 && box.x + box.w <= W - 4 && box.y + box.h <= H - 2 && !occupied.some(o => hits(box, o));
			const claim = box => fits(box) && occupied.push(box) > 0;

			const trail = data.trail.map(p => project(p[0], p[1]));
			const [sx, sy] = project(SUMMIT[0], SUMMIT[1]);
			const route = { trail: trail.map(q => [q[0], q[1], heightAt(q[0], q[1])]), summit: [sx, sy, SUMMIT_HEIGHT] };
			const [campX, campY] = project(...campAt);
			places = [
				{ kind: 'peak', at: route.summit, lines: ['Low’s Peak', '4,095.2 m'] },
				{ kind: 'gate', at: route.trail[0], lines: ['Timpohon Gate', metres(climbed[0][1])] },
				{ kind: 'camp', at: [campX, campY, heightAt(campX, campY)], lines: ['Panalaban', metres(3270)] }
			];
			const headBottom = head.bottom - sheet.getBoundingClientRect().top;
			const flat = places.map(place => place.at);
			// on the scrubbed map the intro has gone by now, so only the static one keeps clear of it
			const spots = layLabels(over, flat, trail, root.classList.contains('is-scrub') ? occupied.slice(1) : occupied, []);
			places.forEach((place, i) => {
				place.home = place.spot = spots[i];
				occupied.push(symbolBox(place.kind, flat[i]));
				if (spots[i]) occupied.push(spots[i].box);
			});
			drawMarks(marks, route);

			// coordinate ticks on the right and bottom edges
			const tick = (str, box, tx, ty, line) => {
				if (!claim(box)) return;
				label(str, tx, ty, color.muted);
				over.strokeStyle = color.muted;
				over.lineWidth = 1;
				over.beginPath();
				over.moveTo(line[0], line[1]);
				over.lineTo(line[2], line[3]);
				over.stroke();
			};
			for (let i = Math.ceil(south * 50); i <= north * 50; i++) {
				const str = (i / 50).toFixed(2) + '° N';
				const y = project(i / 50, west)[1];
				const w = over.measureText(str).width;
				tick(str, { x: W - w - 20, y: y - 9, w: w + 16, h: 18 }, W - w - 16, y, [W - 10, y, W, y]);
			}
			for (let i = Math.ceil(west * 50); i <= east * 50; i++) {
				const str = (i / 50).toFixed(2) + '° E';
				const x = project(north, i / 50)[0];
				const w = over.measureText(str).width;
				tick(str, { x: x - w / 2 - 4, y: H - 26, w: w + 8, h: 24 }, x - w / 2, H - 16, [x, H - 7, x, H]);
			}

			// a few elevation numbers set along the longest index lines
			let placed = 0;
			for (const { level, lines } of indexLines) {
				if (placed >= (W < 700 ? 2 : 5)) break;
				const line = lines.slice().sort((a, b) => b.pts.length - a.pts.length)[0];
				if (!line || line.pts.length < 40) continue;
				for (const f of [0.5, 0.3, 0.7, 0.15, 0.85]) {
					const i = clamp(Math.floor(line.pts.length / 2 * f), 8, line.pts.length / 2 - 9) * 2;
					const at = j => screen(line.pts[j], line.pts[j + 1]);
					const [x, y] = at(i);
					const a = at(i - 16);
					const b = at(i + 16);
					let angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
					if (angle > Math.PI / 2) angle -= Math.PI;
					if (angle < -Math.PI / 2) angle += Math.PI;
					const str = metres(level);
					const w = over.measureText(str).width;
					const bw = Math.abs(Math.cos(angle)) * w + Math.abs(Math.sin(angle)) * 14;
					const bh = Math.abs(Math.sin(angle)) * w + Math.abs(Math.cos(angle)) * 14;
					if (!claim({ x: x - bw / 2 - 4, y: y - bh / 2 - 4, w: bw + 8, h: bh + 8 })) continue;
					over.save();
					over.translate(x, y);
					over.rotate(angle);
					label(str, -w / 2, 0, color.muted);
					over.restore();
					placed++;
					break;
				}
			}

			// paper veil that keeps the intro readable over the lines
			const [veilC, veil] = layer();
			if (narrow && scrubbed) {
				// from the top down to just under the words
				const foot = text.y + text.h;
				const g = veil.createLinearGradient(0, 0, 0, foot + 70);
				g.addColorStop(0, color.paper);
				g.addColorStop(foot / (foot + 70), color.paper + 'E6');
				g.addColorStop(1, color.paper + '00');
				veil.fillStyle = g;
				veil.fillRect(0, 0, W, foot + 70);
			} else if (scrubbed) {
				// an oval with a long falloff, so no edge of it can be seen
				const rx = text.w * 1.15;
				const ry = (H - text.y) * 1.45;
				veil.translate(text.w * 0.3, H);
				veil.scale(rx, ry);
				const g = veil.createRadialGradient(0, 0, 0, 0, 0, 1);
				g.addColorStop(0, color.paper);
				g.addColorStop(0.62, color.paper + 'E6');
				g.addColorStop(1, color.paper + '00');
				veil.fillStyle = g;
				veil.fillRect(-W / rx - 1, -H / ry, 2 * W / rx + 2, H / ry);
			} else {
				const far = W + 2000;
				veil.shadowColor = color.paper;
				veil.shadowBlur = 48 * dpr;
				veil.shadowOffsetX = far * dpr;
				veil.fillStyle = color.paper;
				for (let i = 0; i < 2; i++) veil.fillRect(-200 - far, narrow ? -200 : text.y - 24, text.w + 232, narrow ? text.y + text.h + 224 : H);
				for (const x of [marks, over]) {
					x.globalCompositeOperation = 'destination-out';
					x.setTransform(1, 0, 0, 1, 0, 0);
					x.drawImage(veilC, 0, 0);
				}
			}

			layers = { base: baseC, white: whiteC, marks: marksC, over: overC, veil: veilC, photo: null };
			relief = root.classList.contains('is-scrub') ? buildRelief(route, text, headBottom) : null;
			if (relief) Object.assign(relief, { text, headBottom });
			else flight.still([SUMMIT[1], SUMMIT[0]]);
			placeTurn();
			buildPhoto();

			const a = sheet.getBoundingClientRect();
			headerPoints = [brand, nav].map(node => {
				const r = node.getBoundingClientRect();
				return { node, pts: [0.1, 0.35, 0.65, 0.9].map(u => [r.left - a.left + r.width * u, r.top - a.top + r.height / 2]) };
			});
			cancelAnimationFrame(frame);
			draw();
		}

		function trailStyle(x) {
			x.strokeStyle = color.trail;
			x.lineWidth = 2;
			x.lineJoin = 'round';
			x.setLineDash([7, 5]);
		}

		function drawSummit(x, sx, top, tilt) {
			// upright on its base while tilted, centred on the summit when flat
			const sy = top - 5 * tilt;
			x.beginPath();
			x.moveTo(sx, sy - 8);
			x.lineTo(sx + 7, sy + 5);
			x.lineTo(sx - 7, sy + 5);
			x.closePath();
			if (tilt > 0) {
				x.save();
				x.globalAlpha *= tilt;
				x.fillStyle = color.ink;
				x.fill();
				x.restore();
			}
			x.strokeStyle = color.ink;
			x.lineWidth = 1.8;
			x.stroke();
		}

		function symbolBox(kind, [x, y]) {
			return kind === 'peak' ? { x: x - 9, y: y - 14, w: 18, h: 20 } : { x: x - 6, y: y - 6, w: 12, h: 12 };
		}

		// a label right, left, above or below its point
		function labelBox([x, y], side, w, lines) {
			const h = lines * 17;
			return { x: [x + 11, x - 11 - w, x - w / 2, x - w / 2][side], y: [y - h / 2, y - h / 2, y - h - 13, y + 11][side], w, h };
		}

		// each label takes a side clear of the screen edge, `taken`, every symbol and the labels before it,
		// off the trail if it can; on a small screen the height is dropped before the name is
		function layLabels(x, points, trail, taken, prefer) {
			x.font = '400 13px "Spline Sans Mono", ui-monospace, monospace';
			const used = taken.concat(places.map((place, i) => symbolBox(place.kind, points[i])));
			const clear = box => box.x >= 4 && box.y >= 4 && box.x + box.w <= W - 4 && box.y + box.h <= H - 4 && !used.some(o => hits(box, o));
			const crosses = box => trail.some(q => q[0] > box.x && q[0] < box.x + box.w && q[1] > box.y && q[1] < box.y + box.h);
			return places.map((place, i) => {
				for (let lines = place.lines.length; lines > 0; lines--) {
					const w = Math.max(...place.lines.slice(0, lines).map(text => x.measureText(text).width));
					const sides = [prefer[i], 0, 1, 2, 3].filter(side => side !== undefined && clear(labelBox(points[i], side, w, lines)));
					if (!sides.length) continue;
					const side = sides.find(at => !crosses(labelBox(points[i], at, w, lines)));
					const chosen = side === undefined ? sides[0] : side;
					const box = labelBox(points[i], chosen, w, lines);
					used.push(box);
					return { side: chosen, lines, box };
				}
				return null;
			});
		}

		function drawSymbol(x, kind, [px, py], tilt) {
			if (kind === 'peak') return drawSummit(x, px, py, tilt);
			x.beginPath();
			x.arc(px, py, 4, 0, Math.PI * 2);
			x.fillStyle = kind === 'gate' ? color.ink : color.paper;
			x.fill();
			if (kind !== 'camp') return;
			x.strokeStyle = color.trail;
			x.lineWidth = 2;
			x.stroke();
		}

		// always upright, whichever way the model faces
		function drawLabel(x, [px, py], lines, spot) {
			if (!spot) return;
			const { side, box } = spot;
			x.font = '400 13px "Spline Sans Mono", ui-monospace, monospace';
			x.textBaseline = 'middle';
			x.textAlign = ['left', 'right', 'center', 'center'][side];
			const tx = [box.x, box.x + box.w, px, px][side];
			x.lineJoin = 'round';
			x.lineWidth = 4;
			x.strokeStyle = color.paper;
			x.fillStyle = color.ink;
			lines.slice(0, spot.lines).forEach((line, i) => {
				x.strokeText(line, tx, box.y + 9 + i * 17);
				x.fillText(line, tx, box.y + 9 + i * 17);
			});
			x.textAlign = 'left';
		}

		// trail, places and their names on the flat map
		function drawMarks(x, route) {
			x.beginPath();
			route.trail.forEach((q, i) => x[i ? 'lineTo' : 'moveTo'](q[0], q[1]));
			trailStyle(x);
			x.stroke();
			x.setLineDash([]);
			for (const { kind, at } of places) drawSymbol(x, kind, at, 0);
			for (const { at, lines, home } of places) drawLabel(x, at, lines, home);
		}

		// the places on the model, ghosted while higher ground stands between them and the reader
		function standMarks(tilt, rise, textAlpha, fade) {
			const r = relief;
			const m = view(r, tilt);
			const front = r.lo + (SUMMIT_HEIGHT - r.lo) * rise;
			const yaw = home + (spin - home) * tilt;
			const at = q => [m.a * q[0] + m.c * q[1] + m.e, m.b * q[0] + m.d * q[1] + m.f - m.up * (Math.min(q[2], front) - r.lo)];
			const points = places.map(place => at(place.at));
			const climb = 1 / (r.ppm * Math.tan(m.pitch));
			const shown = places.map(place => {
				const height = Math.min(place.at[2], front);
				let hidden = 0;
				// walk towards the reader; the sight line rises as it goes
				for (let step = 8; climb < 1e6 && step < 2 * r.radius; step += 5) {
					const x = place.at[0] + step * Math.sin(yaw);
					const y = place.at[1] + step * Math.cos(yaw);
					if (Math.hypot(x - r.centre[0], y - r.centre[1]) > r.radius) break;
					const ground = Math.floor(Math.min(heightAt(x, y), front) / 100) * 100;
					hidden = Math.max(hidden, ground - height - step * climb);
				}
				return 1 - 0.35 * ramp(hidden, 0, 80);
			});
			const taken = [{ x: 0, y: 0, w: W, h: r.headBottom + 2 }];
			if (textAlpha > 0.05) taken.push(r.text);
			// labels settle on their flat-map sides on the way down
			const prefer = places.map(place => {
				const spot = tilt < 0.5 ? place.home : place.spot;
				return spot ? spot.side : undefined;
			});
			const spots = layLabels(ctx, points, r.trail.map(at), taken, prefer);
			ctx.save();
			ctx.scale(dpr, dpr);
			places.forEach((place, i) => {
				place.spot = spots[i];
				if (textAlpha > 0.05 && hits(symbolBox(place.kind, points[i]), r.text)) return;
				ctx.globalAlpha = shown[i] * fade;
				drawSymbol(ctx, place.kind, points[i], tilt);
			});
			places.forEach((place, i) => {
				ctx.globalAlpha = shown[i] * fade;
				drawLabel(ctx, points[i], place.lines, spots[i]);
			});
			ctx.restore();
		}

		// flat map pixels + height -> screen, at `tilt` 1 (3D) to 0 (the flat map itself)
		function view(r, tilt) {
			const yaw = home + (spin - home) * tilt;
			const pitch = tip * tilt;
			const [cx, cy] = r.centre;
			const { left, right, top, bottom } = r.box;
			// fitted to the round base, so the size holds at every angle of turn
			const depth = r.radius * Math.cos(tip);
			const peak = (r.summit[2] - r.lo) * r.ppm * Math.sin(tip);
			const above = Math.max(depth, r.off * Math.cos(tip) + peak);
			const fit = Math.min((right - left) / (2 * r.radius), (bottom - top - BASE) / (above + depth));
			const tx = (left + right) / 2;
			const ty = (top + bottom - BASE) / 2 + fit * ((above - depth) / 2 - peak);
			const k = 1 + (fit - 1) * tilt;
			const a = k * Math.cos(yaw);
			const b = k * Math.cos(pitch) * Math.sin(yaw);
			const c = -k * Math.sin(yaw);
			const d = k * Math.cos(pitch) * Math.cos(yaw);
			const up = k * r.ppm * Math.sin(pitch);
			const e = cx + (tx - cx) * tilt - a * cx - c * cy;
			const f = cy + (ty - cy) * tilt + up * (r.summit[2] - r.lo) - b * cx - d * cy;
			return { a, b, c, d, e, f, up, k, pitch, x: a * cx + c * cy + e, y: b * cx + d * cy + f, above: fit * above, fit };
		}

		function buildRelief(route, text, headBottom) {
			const cw = cellW();
			const ch = cellH();
			const px = s / 110574;
			const [sx, sy] = route.summit;
			const [gx, gy] = route.trail[0];
			const reach = (x, y) => Math.max(...route.trail.map(q => Math.hypot(q[0] - x, q[1] - y)));
			// a round base holding the summit and the whole trail, kept inside the data
			const wide = (full.cols - 1) * cw;
			const tall = (full.rows - 1) * ch;
			let cx = (sx + gx) / 2;
			let cy = (sy + gy) / 2;
			const radius = Math.min(Math.max(5200 * px, reach(cx, cy) + 500 * px), wide / 2, tall / 2);
			cx = clamp(cx, ox + radius, ox + wide - radius);
			cy = clamp(cy, oy + radius, oy + tall - radius);
			const col = x => clamp(Math.round((x - ox) / cw), 0, full.cols - 1);
			const row = y => clamp(Math.round((y - oy) / ch), 0, full.rows - 1);
			const disc = gridPart(Math.max(0, col(cx - radius) - 2), Math.max(0, row(cy - radius) - 2), Math.min(full.cols - 1, col(cx + radius) + 2), Math.min(full.rows - 1, row(cy + radius) + 2));
			// the flat view plus a margin, and the whole base
			const g = gridPart(
				Math.max(0, Math.min(sub.x0 - 12, disc.x0)),
				Math.max(0, Math.min(sub.y0 - 12, disc.y0)),
				Math.min(full.cols - 1, Math.max(sub.x0 + sub.cols + 11, disc.x0 + disc.cols - 1)),
				Math.min(full.rows - 1, Math.max(sub.y0 + sub.rows + 11, disc.y0 + disc.rows - 1))
			);
			const inside = new Float32Array(disc.v.length);
			let lowest = Infinity;
			for (let y = 0; y < disc.rows; y++) {
				for (let x = 0; x < disc.cols; x++) {
					const [qx, qy] = screen(x, y, disc);
					const i = y * disc.cols + x;
					inside[i] = radius - Math.hypot(qx - cx, qy - cy);
					if (inside[i] >= 0) lowest = Math.min(lowest, disc.v[i]);
				}
			}
			const lo = Math.floor(lowest / 100) * 100;
			let min = Infinity;
			for (const m of g.v) min = Math.min(min, m);
			const cut = { ...disc, v: new Float32Array(disc.v.length) };
			const levels = [];
			// half steps over the granite at the top, in 3D only
			for (let h = Math.ceil(min / 100) * 100; h < SUMMIT_HEIGHT; h += h >= 3700 ? 50 : 100) {
				const level = { h };
				levels.push(level);
				if (sheets) continue;
				Object.assign(level, { fill: new Path2D(), line: new Path2D() });
				for (const l of contour(g, h, true)) addLine(level.fill, l, g);
				for (const l of contour(g, h, false)) addLine(level.line, l, g);
				if (h >= lo) {
					// the same level cut to the base, plus the part of the rim it reaches
					for (let i = 0; i < cut.v.length; i++) cut.v[i] = Math.min(disc.v[i], h + inside[i] * 50);
					level.discFill = new Path2D();
					level.discLine = new Path2D();
					level.rim = new Path2D();
					for (const l of contour(cut, h, true)) addLine(level.discFill, l, cut);
					for (const l of contour(cut, h, false)) addLine(level.discLine, l, cut);
					let pen = false;
					for (let i = 0; i <= 180; i++) {
						const x = cx + radius * Math.cos(i / 90 * Math.PI);
						const y = cy + radius * Math.sin(i / 90 * Math.PI);
						const on = heightAt(x, y) > h;
						if (on) level.rim[pen ? 'lineTo' : 'moveTo'](x, y);
						pen = on;
					}
				}
			}
			// wide: right of centre beside the intro; narrow: below it, clear of the phone's toolbar
			const narrow = W < 700;
			const safe = H - kit.view().bar;
			const box = {
				left: narrow ? 0.03 * W : 0.3 * W,
				right: 0.97 * W,
				top: narrow ? text.y + text.h + 10 : headBottom + 24,
				// room under the base for the hint
				bottom: (narrow ? safe - 10 : 0.86 * H) - 26
			};
			box.bottom = Math.max(box.bottom, box.top + 120);
			// far enough to cover every corner of the screen by the end of the tilt
			const cover = Math.max(...[[0, 0], [W, 0], [0, H], [W, H]].map(q => Math.hypot(q[0] - cx, q[1] - cy))) + 4;
			const [west_, north_] = screen(0, 0, g);
			const extent = [west_, north_, west_ + (g.cols - 1) * cw, north_ + (g.rows - 1) * ch];
			return { ...route, levels, lo, extent, ppm: px * RISE, centre: [cx, cy], radius, cover, off: Math.hypot(sx - cx, sy - cy), box };
		}

		// the turning control sits over the model as it stands at the top
		function placeTurn() {
			if (!turn || !relief) return;
			const m = view(relief, 1);
			const rx = relief.radius * m.fit;
			const top = m.y - m.above;
			Object.assign(turn.style, { left: m.x - rx + 'px', top: top + 'px', width: 2 * rx + 'px', height: m.y + rx * Math.cos(tip) + BASE + 26 - top + 'px' });
		}

		// the model's sheet that a height lies on
		const sheetOf = h => h >= 3700 ? Math.floor(h / 50) * 50 : Math.floor(h / 100) * 100;

		const mix = (from, to, t) => 'rgb(' + [1, 3, 5].map(i => {
			const a = parseInt(from.slice(i, i + 2), 16);
			return Math.round(a + (parseInt(to.slice(i, i + 2), 16) - a) * t);
		}) + ')';

		function drawRelief(tilt, rise) {
			const r = relief;
			const m = view(r, tilt);
			// height the growing model has reached
			const front = r.lo + (SUMMIT_HEIGHT - r.lo) * rise;
			const small = W < 700;
			// untilted, the ready-cut shapes are drawn; while tilting the base widens, so levels are clipped
			const whole = tilt < 0.9999;
			const radius = r.radius + (r.cover - r.radius) * (1 - tilt) ** 1.5;
			const rx = m.k * radius;
			const ry = rx * Math.cos(m.pitch);
			const liftOf = h => m.up * (Math.min(h, front) - r.lo);
			const oval = lift => {
				ctx.beginPath();
				ctx.ellipse(m.x, m.y - lift, rx, ry, 0, 0, Math.PI * 2);
			};
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.fillStyle = color.paper;
			ctx.fillRect(0, 0, W, H);
			ctx.lineJoin = 'round';
			if (tilt > 0) {
				// the side of the base: two ovals and the band between them
				ctx.globalAlpha = tilt;
				ctx.fillStyle = mix(color.paper, color.contour, 0.45);
				oval(-BASE * tilt);
				ctx.fill();
				ctx.fillRect(m.x - rx, m.y, 2 * rx, BASE * tilt);
				ctx.strokeStyle = color['contour-index'];
				ctx.lineWidth = 1;
				ctx.stroke();
				ctx.fillStyle = mix(color.paper, color.contour, 0.1);
				oval(0);
				ctx.fill();
				ctx.stroke();
			}

			// each stretch of trail is painted with its own level, so higher ground hides it
			const at = q => [m.a * q[0] + m.c * q[1] + m.e, m.b * q[0] + m.d * q[1] + m.f - liftOf(q[2])];
			const runs = new Map();
			let run = null;
			let length = 0;
			let from = at(r.trail[0]);
			for (let i = 1; i < r.trail.length; i++) {
				const to = at(r.trail[i]);
				const h = sheetOf(Math.min(Math.max(r.trail[i - 1][2], r.trail[i][2]), front));
				if (!run || run.h !== h) {
					run = { h, offset: length, pts: [from] };
					if (!runs.has(h)) runs.set(h, []);
					runs.get(h).push(run);
				}
				run.pts.push(to);
				length += Math.hypot(to[0] - from[0], to[1] - from[1]);
				from = to;
			}

			// small screens draw half the levels until the map has nearly flattened
			const strength = h => {
				let alpha = small && h % 500 && h % 200 ? ramp(1 - tilt, 0.6, 1) : 1;
				// ground below the base only joins as the map flattens
				if (h < r.lo) alpha *= whole ? ramp(1 - tilt, 0, 0.5) : 0;
				if (h % 100) alpha *= ramp(tilt, 0, 0.5);
				return alpha;
			};
			const tint = h => mix(color.paper, color.contour, tilt * (0.1 + 0.65 * Math.max(0, (h - r.lo) / (SUMMIT_HEIGHT - r.lo)) ** 1.5));
			const ghost = () => {
				// the stretches behind the mountain show through as a faint ghost
				if (tilt > 0) {
					ctx.globalAlpha = 0.45 * tilt;
					ctx.beginPath();
					r.trail.forEach((q, i) => ctx[i ? 'lineTo' : 'moveTo'](...at(q)));
					trailStyle(ctx);
					ctx.stroke();
					ctx.setLineDash([]);
				}
				ctx.globalAlpha = 1;
				ctx.setTransform(1, 0, 0, 1, 0, 0);
			};
			if (sheets) {
				const levels = r.levels.map(({ h }) => {
					const alpha = strength(h);
					return { h, alpha, lift: liftOf(h), index: h % 500 === 0, fill: tint(h), rim: h >= r.lo ? alpha * ramp(tilt, 0.3, 1) : 0 };
				});
				sheets.draw({ W, H, dpr, m, centre: r.centre, radius, grid: [ox, oy, cellW(), cellH()], extent: r.extent, tilt, levels, runs, colors: color });
				ctx.globalAlpha = 1;
				ctx.drawImage(sheets.canvas, 0, 0, W, H);
				return ghost();
			}

			const stroke = (path, alpha, index) => {
				if (tilt > 0) {
					// a shadow under each cut sheet
					ctx.globalAlpha = alpha * 0.7 * tilt;
					ctx.strokeStyle = color.night;
					ctx.lineWidth = 3;
					ctx.translate(0, 2.5);
					ctx.stroke(path);
					ctx.translate(0, -2.5);
				}
				ctx.globalAlpha = alpha;
				ctx.strokeStyle = color[index ? 'contour-index' : 'contour'];
				ctx.lineWidth = index ? 1.3 : 0.8;
				ctx.stroke(path);
			};
			for (const level of r.levels) {
				const { h } = level;
				const index = h % 500 === 0;
				const alpha = strength(h);
				if (alpha) {
					const matrix = new DOMMatrix([m.a, m.b, m.c, m.d, m.e, m.f - liftOf(h)]);
					const moved = path => {
						const out = new Path2D();
						out.addPath(path, matrix);
						return out;
					};
					ctx.save();
					if (whole) {
						oval(liftOf(h));
						ctx.clip();
					}
					ctx.globalAlpha = alpha;
					ctx.fillStyle = tint(h);
					ctx.fill(moved(whole ? level.fill : level.discFill));
					stroke(moved(whole ? level.line : level.discLine), alpha, index);
					ctx.restore();
					const rim = whole && level.rim ? alpha * ramp(tilt, 0.3, 1) : 0;
					if (rim) stroke(moved(level.rim), rim, index);
				}
				ctx.globalAlpha = 1;
				for (const { offset, pts } of runs.get(h) || []) {
					ctx.beginPath();
					pts.forEach((q, i) => ctx[i ? 'lineTo' : 'moveTo'](q[0], q[1]));
					trailStyle(ctx);
					ctx.lineDashOffset = offset;
					ctx.stroke();
					ctx.setLineDash([]);
					ctx.lineDashOffset = 0;
				}
			}
			ghost();
		}

		function buildPhoto() {
			if (!layers.base || !root.classList.contains('is-scrub') || !photo.complete || !photo.naturalWidth) return;
			const [c, x] = layer();
			const iw = photo.naturalWidth;
			const ih = photo.naturalHeight;
			const k = Math.max(W / iw, H / ih);
			// a tall photo on a wide screen: keep the horizon just below the middle
			x.drawImage(photo, (W - iw * k) * 0.65, clamp(H * 0.58 - ih * k * 0.6, H - ih * k, 0), iw * k, ih * k);
			// scrim for the header, and a fade so the silhouette runs into the night section
			const shadeBand = (y0, y1, from, to) => {
				const g = x.createLinearGradient(0, y0, 0, y1);
				g.addColorStop(0, from);
				g.addColorStop(1, to);
				x.fillStyle = g;
				x.fillRect(0, y0, W, y1 - y0);
			};
			shadeBand(0, 170, color.night + 'B3', color.night + '00');
			shadeBand(H * 0.62, H * 0.96, color.night + '00', color.night);
			x.fillStyle = color.night;
			x.fillRect(0, H * 0.96 - 1, W, H * 0.04 + 2);
			layers.photo = c;
		}

		const gridAt = (x, y) => {
			const i = clamp(Math.round((x - ox) / cellW()), 0, full.cols - 1);
			const j = clamp(Math.round((y - oy) / cellH()), 0, full.rows - 1);
			return full.v[j * full.cols + i];
		};

		// bilinear, so the trail does not step from cell to cell
		function heightAt(x, y) {
			const u = clamp((x - ox) / cellW(), 0, full.cols - 1.001);
			const v = clamp((y - oy) / cellH(), 0, full.rows - 1.001);
			const i = Math.floor(u);
			const j = Math.floor(v);
			const at = (a, b) => full.v[b * full.cols + a];
			const top = at(i, j) + (at(i + 1, j) - at(i, j)) * (u - i);
			const low = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * (u - i);
			return top + (low - top) * (v - j);
		}

		// outline of the region, skipping the runs that only follow the grid edge
		function strokeFront(lines) {
			const mx = sub.cols - 1.01;
			const my = sub.rows - 1.01;
			const cw = cellW();
			const ch = cellH();
			const [x0, y0] = screen(0, 0);
			ctx.beginPath();
			for (const { pts } of lines) {
				const n = pts.length;
				ctx.moveTo(x0 + pts[0] * cw, y0 + pts[1] * ch);
				for (let i = 2; i <= n; i += 2) {
					const a = i % n;
					const b = i - 2;
					const edge = (pts[a] < 0.01 && pts[b] < 0.01) || (pts[a] > mx && pts[b] > mx) || (pts[a + 1] < 0.01 && pts[b + 1] < 0.01) || (pts[a + 1] > my && pts[b + 1] > my);
					ctx[edge ? 'moveTo' : 'lineTo'](x0 + pts[a] * cw, y0 + pts[a + 1] * ch);
				}
			}
			ctx.strokeStyle = color['trail-dark'];
			ctx.lineWidth = 2;
			ctx.lineJoin = 'round';
			ctx.stroke();
		}

		function draw() {
			queued = false;
			if (!layers.base) return;
			const scrub = root.classList.contains('is-scrub');
			let p = 0;
			if (scrub) {
				const r = section.getBoundingClientRect();
				const before = (HELLO + FLIGHT + STAND) * H;
				p = clamp((-r.top - before) / Math.max(1, r.height - H - before), 0, 1);
				down = relief ? flight.draw({
					y: -r.top, W, H, dpr, bar: kit.view().bar, hello: HELLO * H, length: FLIGHT * H,
					model: view(relief, 1), relief, scale: s, canvas, sheet, request,
					lonLat: [west + (relief.centre[0] - ox) / (K * s), north - (relief.centre[1] - oy) / s]
				}) : 1;
				if (down < 1) born = null;
				if (!down) return;
			}
			// on phones the map grows up into the words, so they leave first
			const textAlpha = scrub ? 1 - (W < 700 ? ramp(p, 0.05, 0.14) : ramp(p, 0.2, 0.3)) : 1;
			const f = layers.photo ? ramp(p, 0.44, 0.84) : 0;
			const level = f <= 0 ? Infinity : f >= 1 ? -Infinity : sorted[Math.floor((1 - f) * (sorted.length - 1))];
			const marksAlpha = scrub ? 1 - ramp(p, 0.46, 0.56) : 1;
			const labelAlpha = scrub ? ramp(p, FLAT, 0.4) * marksAlpha : 1;
			let rise = 1;

			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.globalAlpha = 1;
			const now = performance.now();
			const dt = Math.min(0.05, (now - last) / 1000);
			last = now;
			let stand = null;
			// it turns slowly by itself at the top, easing in 3 s after a hand lets go
			const turning = relief && down === 1 && p < 0.002 && !still.matches;
			if (turning && born !== null && now - born > 1600 && !drag && !velocity && now - touched > 3000) {
				spinGain = Math.min(1, spinGain + dt / 1.5);
				spin += spinGain * dt * 2 * Math.PI / 80;
			} else spinGain = 0;
			if (p >= 0.05) velocity = 0;
			if (velocity && !drag) {
				spin += velocity * dt;
				velocity = Math.abs(velocity) > 0.05 ? velocity * Math.exp(-3.5 * dt) : 0;
			}
			if (p < 0.005) home = Math.round(spin / (2 * Math.PI)) * 2 * Math.PI;
			if (relief && p < FLAT) {
				if (born === null && down === 1) born = now;
				// it rises as the camera comes down to it
				rise = ramp(down, 0.5, 1);
				const u = p / FLAT;
				stand = [1 - u * u * (3 - 2 * u), rise * rise * (3 - 2 * rise)];
				drawRelief(...stand);
				if (turn) turn.style.opacity = ramp(down, 0.95, 1);
				// the last sliver blends into the flat layers, so the handover cannot be seen
				const blend = ramp(p, FLAT - 0.007, FLAT);
				if (blend > 0) {
					ctx.globalAlpha = blend;
					ctx.drawImage(layers.base, 0, 0);
					ctx.drawImage(layers.marks, 0, 0);
				}
			} else if (f >= 1) {
				ctx.drawImage(layers.photo, 0, 0);
			} else {
				ctx.drawImage(layers.base, 0, 0);
				if (f > 0) {
					const lines = contour(sub, level, true);
					const region = new Path2D();
					for (const line of lines) addLine(region, line);
					ctx.save();
					ctx.scale(dpr, dpr);
					ctx.clip(region);
					ctx.setTransform(1, 0, 0, 1, 0, 0);
					ctx.drawImage(layers.photo, 0, 0);
					ctx.globalAlpha = 0.28 * (1 - ramp(f, 0.6, 1));
					ctx.drawImage(layers.white, 0, 0);
					ctx.restore();
					ctx.save();
					ctx.scale(dpr, dpr);
					strokeFront(lines);
					ctx.restore();
				}
			}
			if (textAlpha > 0) {
				ctx.globalAlpha = textAlpha * 0.94 * ramp(down, 0.8, 1);
				ctx.drawImage(layers.veil, 0, 0);
			}
			// over the veil; the label steps out of the intro's way by itself
			ctx.globalAlpha = 1;
			// they give way to the flat layer's own copies as it blends in
			if (stand && down > 0.85) standMarks(...stand, textAlpha, (1 - ramp(p, FLAT - 0.007, FLAT)) * ramp(down, 0.85, 1));
			if (!(relief && p < FLAT) && marksAlpha > 0) {
				ctx.globalAlpha = marksAlpha;
				ctx.drawImage(layers.marks, 0, 0);
				ctx.globalAlpha = labelAlpha;
				ctx.drawImage(layers.over, 0, 0);
			}
			ctx.globalAlpha = 1;
			// keep going while the model is turning or coasting after a drag
			if (turning || (relief && velocity && !drag)) request();
			if (turn) {
				turn.style.visibility = relief && down === 1 && p < 0.05 ? '' : 'hidden';
				hint.style.opacity = turned ? 0 : 1 - ramp(p, 0, 0.03);
				const degrees = Math.round(((spin / DEG) % 360 + 360) % 360);
				turn.setAttribute('aria-valuenow', degrees);
				turn.setAttribute('aria-valuetext', 'Turned ' + degrees + ' degrees');
			}

			if (!scrub) return;
			intro.style.opacity = textAlpha;
			intro.style.visibility = textAlpha > 0 ? '' : 'hidden';
			const words = layers.photo ? ramp(p, 0.88, 0.95) : 0;
			caption.style.opacity = words;
			caption.style.visibility = words > 0 ? '' : 'hidden';
			// the header leaves upwards as the caption arrives
			const gone = layers.photo ? ramp(p, 0.84, 0.93) : 0;
			header.style.transform = gone ? 'translateY(' + -gone * 100 + '%)' : '';
			header.style.visibility = gone >= 1 ? 'hidden' : '';
			const reveal = f > 0 && f < 1;
			readout.style.visibility = reveal ? 'visible' : 'hidden';
			if (reveal) {
				readout.textContent = 'above ' + metres(level);
			}
			for (const { node, pts } of headerPoints) {
				const covered = pts.filter(q => f >= 1 || gridAt(q[0], q[1]) > level).length;
				node.classList.toggle('is-light', covered >= 2);
			}
		}

		function request() {
			if (queued || !visible) return;
			queued = true;
			frame = requestAnimationFrame(draw);
		}

		function takeOver() {
			turned = true;
			touched = performance.now();
		}

		function release(e) {
			if (!drag || e.pointerId !== drag.id) return;
			// no coasting if the pointer rested before letting go, or the page took the swipe
			if (e.type === 'pointercancel' || e.timeStamp - drag.time > 80) velocity = 0;
			drag = null;
			touched = performance.now();
			turn.classList.remove('is-grabbing');
			request();
		}

		if (root.classList.contains('is-scrub')) {
			turn = document.createElement('div');
			turn.className = 'turn';
			const names = { role: 'slider', tabindex: 0, 'aria-label': 'Turn the 3D model of Mount Kinabalu', 'aria-valuemin': 0, 'aria-valuemax': 359 };
			for (const name in names) turn.setAttribute(name, names[name]);
			hint = document.createElement('span');
			hint.textContent = 'Drag to turn';
			turn.appendChild(hint);
			sheet.insertBefore(turn, intro);
			turn.addEventListener('pointerdown', e => {
				if (e.button) return;
				drag = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp, touch: e.pointerType === 'touch', moved: false };
				velocity = 0;
				spinGain = 0;
				turn.setPointerCapture(e.pointerId);
				turn.classList.add('is-grabbing');
			});
			turn.addEventListener('pointermove', e => {
				if (!drag || e.pointerId !== drag.id) return;
				const dx = e.clientX - drag.x;
				const dy = e.clientY - drag.y;
				// a finger must travel sideways a little, so a vertical swipe does not nudge the model
				if (!drag.moved && Math.abs(dx) < (drag.touch ? 8 : 3) && (drag.touch || Math.abs(dy) < 3)) return;
				const ms = Math.max(8, e.timeStamp - drag.time);
				if (drag.moved) {
					spin -= dx * 0.01;
					if (!drag.touch) tip = clamp(tip - dy * 0.005, PITCH_MIN, PITCH_MAX);
					velocity = clamp(-dx * 10 / ms, -6, 6);
				}
				takeOver();
				Object.assign(drag, { x: e.clientX, y: e.clientY, time: e.timeStamp, moved: true });
				request();
			});
			turn.addEventListener('pointerup', release);
			turn.addEventListener('pointercancel', release);
			turn.addEventListener('keydown', e => {
				const way = e.key === 'ArrowLeft' ? 1 : e.key === 'ArrowRight' ? -1 : 0;
				if (!way) return;
				e.preventDefault();
				takeOver();
				spin += way * 15 * DEG;
				request();
			});
		}

		let timer = 0;
		const rebuild = () => {
			cancelAnimationFrame(timer);
			timer = requestAnimationFrame(build);
		};
		new ResizeObserver(rebuild).observe(sheet);
		new IntersectionObserver(entries => {
			visible = entries[0].isIntersecting;
			request();
		}).observe(section);
		addEventListener('scroll', request, { passive: true });
		photo.addEventListener('load', () => {
			buildPhoto();
			request();
		});
		Promise.all([
			document.fonts.load('400 13px "Spline Sans Mono"'),
			document.fonts.ready
		]).then(rebuild, rebuild);
	}

	// ---------- Elevation profile ----------

	function startProfile(data) {
		const box = $('.profile');
		const prof = liftSummit(data.profile, SUMMIT_HEIGHT, 16);
		const length = prof[prof.length - 1][0];
		const entries = [
			{ key: 'gate', name: 'Timpohon Gate', km: 0 },
			{ key: 'panalaban', km: firstAbove(prof, 3270) },
			{ key: 'attack', km: firstAbove(prof, 3400) },
			{ key: 'milkyway', km: Math.min(7.36, length) },
			{ key: 'peak', name: "Low’s Peak", km: length }
		];

		const heightAt = km => {
			let i = 1;
			while (i < prof.length - 1 && prof[i][0] < km) i++;
			const a = prof[i - 1];
			const b = prof[i];
			return a[1] + (b[1] - a[1]) * clamp((km - a[0]) / (b[0] - a[0] || 1), 0, 1);
		};
		const heights = prof.map(p => p[1]);
		const lo = Math.floor(Math.min(...heights) / 500) * 500;
		const hi = Math.ceil(Math.max(...heights) / 500) * 500;
		let current = 0;
		let move = () => {};
		let scale = null;

		function render() {
			const W = box.clientWidth;
			const H = box.clientHeight;
			const L = 60;
			const R = 10;
			const T = 40;
			const B = 30;
			const X = km => L + km / length * (W - L - R);
			const Y = m => H - B - (m - lo) / (hi - lo) * (H - T - B);
			scale = { L, R, W };
			box.textContent = '';
			const svg = el('svg', {
				width: W, height: H, role: 'img',
				'aria-label': 'Elevation profile from Timpohon Gate, ' + metres(prof[0][1]) + ", to Low’s Peak, " + metres(prof[prof.length - 1][1])
			}, box);
			for (let m = lo; m <= hi; m += 500) {
				el('line', { class: 'rule', x1: L, x2: W - R, y1: Y(m), y2: Y(m) }, svg);
				if (m % 1000 === 0) el('text', { class: 'axis', x: 0, y: Y(m) + 4 }, svg, metres(m));
			}
			// every second kilometre is enough to read distance
			const every = 2;
			for (let km = 0; km <= length; km += every) {
				el('line', { class: 'rule', x1: X(km), x2: X(km), y1: H - B, y2: H - B + 5 }, svg);
				// the last tick can sit at the right edge: keep its label inside
				const end = X(km) > W - 24;
				el('text', { class: 'axis', x: end ? W : X(km), y: H - 8, 'text-anchor': end ? 'end' : 'middle' }, svg, km + ' km');
			}
			el('path', { class: 'line', d: 'M' + prof.map(p => X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('L') }, svg);

			const taken = [];
			entries.forEach((entry, i) => {
				const x = X(entry.km);
				const y = Y(heightAt(entry.km));
				el('line', { class: 'mark', x1: x, x2: x, y1: y - 6, y2: y + 6 }, svg);
				// only the two ends are named; the photos carry the rest
				if (!entry.name) return;
				// the line climbs left to right, so up-left of a point is clear of it
				const start = i === 0;
				const text = el('text', { class: 'place', x: start ? x + 8 : x - 8, y: start ? y + 18 : y - 8, 'text-anchor': start ? 'start' : 'end' }, svg, entry.name);
				const b = text.getBBox();
				const crosses = prof.some(p => {
					const px = X(p[0]);
					const py = Y(p[1]);
					return px > b.x - 2 && px < b.x + b.width + 2 && py > b.y - 1 && py < b.y + b.height + 1;
				});
				const clash = taken.some(o => b.x < o.x + o.width + 6 && b.x + b.width + 6 > o.x && b.y < o.y + o.height && b.y + b.height > o.y);
				if (crosses || clash || b.x < L || b.x + b.width > W || b.y < 22 || b.y + b.height > H - B) text.remove();
				else taken.push(b);
			});

			const cursor = el('line', { class: 'cursor', y1: 22, y2: H - B }, svg);
			const dot = el('circle', { class: 'dot', r: 5 }, svg);
			const value = el('text', { class: 'value', y: 15 }, svg);
			move = km => {
				current = clamp(km, 0, length);
				const m = heightAt(current);
				const x = X(current);
				cursor.setAttribute('x1', x);
				cursor.setAttribute('x2', x);
				// stop the cursor line short of a place name it would strike through
				const over = taken.filter(b => x > b.x - 2 && x < b.x + b.width + 2);
				cursor.setAttribute('y1', over.length ? Math.max(...over.map(b => b.y + b.height)) : 22);
				dot.setAttribute('cx', x);
				dot.setAttribute('cy', Y(m));
				value.textContent = current.toFixed(1) + ' km, ' + metres(m);
				const w = value.getComputedTextLength();
				value.setAttribute('x', clamp(x - w / 2, 0, W - w));
			};
			move(current);
		}

		const point = e => {
			const x = e.clientX - box.getBoundingClientRect().left;
			if (scale) move((x - scale.L) / (scale.W - scale.L - scale.R) * length);
		};
		box.addEventListener('pointermove', point);
		box.addEventListener('pointerdown', point);
		const section = $('.hike');
		const heading = $('.hike h2');
		const track = $('.log-track');
		const log = $('.log');
		const shots = [...log.children];
		const kmOf = key => entries.find(e => e.key === key).km;
		const where = { park: 0, arrive: kmOf('panalaban'), panalaban: kmOf('panalaban'), attack: kmOf('attack'), milkyway: kmOf('milkyway'), peak: length, group: length };
		const marks = shots.map(li => where[li.dataset.key]);
		const stops = [0, ...marks];
		// wide screens move the photos sideways; the same test as home.css
		const carousel = matchMedia('(min-width: 64rem) and (min-height: 521px) and (prefers-reduced-motion: no-preference)');
		let centres = [];
		// where each photo's rest starts along the held scroll; between rests the strip keeps one
		// speed, so a wide photo takes longer to pass instead of flying by
		let starts = [];
		let rest = 0;
		let pace = 1;
		function share() {
			const total = Math.max(1, track.offsetHeight - log.offsetHeight);
			rest = Math.min(kit.view().tall * 0.12, total * 0.5 / shots.length);
			pace = (total - rest * shots.length) / (centres[centres.length - 1] - centres[0] || 1);
			starts = centres.map((c, i) => i * rest + (c - centres[0]) * pace);
		}
		let place = 0;
		let queued = false;
		let grab = null;

		// page scroll position that rests photo i in the middle
		const scrollFor = i => {
			const pin = parseFloat(getComputedStyle(log).top) || 0;
			return scrollY + track.getBoundingClientRect().top - pin + starts[i] + rest / 2;
		};
		const go = i => scrollTo({ top: scrollFor(clamp(i, 0, shots.length - 1)), behavior: 'smooth' });

		function slide() {
			const r = track.getBoundingClientRect();
			const pin = parseFloat(getComputedStyle(log).top) || 0;
			const at = pin - r.top;
			let i = 0;
			while (i < shots.length - 2 && at >= starts[i + 1]) i++;
			// each photo waits in the middle before the next one comes
			const e = ramp(at, starts[i] + rest, starts[i + 1]);
			place = i + e;
			const middle = root.clientWidth / 2 - r.left;
			log.style.transform = 'translateX(' + (middle - centres[i] - (centres[i + 1] - centres[i]) * e).toFixed(1) + 'px)';
			shots.forEach((li, j) => {
				const away = Math.min(1, Math.abs(place - j));
				li.style.transform = 'scale(' + (1 - 0.18 * away).toFixed(3) + ')';
				// dimmed, not see-through: nothing behind may show in it
				li.style.filter = away ? 'brightness(' + (1 - 0.55 * away).toFixed(2) + ')' : '';
				li.classList.toggle('is-now', j === Math.round(place));
			});
			move(marks[i] + (marks[i + 1] - marks[i]) * e);
		}

		// 0 with the sunrise photo at rest, 1 at the end of the section; the trail reads it
		function afterPeak() {
			const peak = shots.length - 2;
			let rest;
			if (section.classList.contains('is-carousel')) rest = scrollFor(peak);
			else {
				const r = shots[peak].getBoundingClientRect();
				rest = scrollY + r.top + r.height / 2 - (heading.offsetHeight + box.offsetHeight + innerHeight) / 2;
			}
			const end = scrollY + section.getBoundingClientRect().bottom - innerHeight;
			section.afterPeak = clamp((scrollY - rest) / Math.max(1, end - rest), 0, 1);
		}

		// the dot follows the photo in view
		function follow() {
			queued = false;
			if (!scale) return;
			afterPeak();
			if (section.classList.contains('is-carousel')) return slide();
			const mid = (heading.offsetHeight + box.offsetHeight + innerHeight) / 2;
			const middles = shots.map(li => {
				const r = li.getBoundingClientRect();
				return r.top + r.height / 2;
			});
			let i = -1;
			while (i < shots.length - 1 && middles[i + 1] <= mid) i++;
			if (i < 0) move(stops[1] * ramp(innerHeight - middles[0], 0, innerHeight - mid));
			else if (i === shots.length - 1) move(stops[i + 1]);
			else move(stops[i + 1] + (stops[i + 2] - stops[i + 1]) * clamp((mid - middles[i]) / Math.max(1, middles[i + 1] - middles[i]), 0, 1));
		}
		const ask = () => {
			if (queued) return;
			queued = true;
			requestAnimationFrame(follow);
		};
		const redraw = () => {
			const on = carousel.matches;
			section.classList.toggle('is-carousel', on);
			if (!on) {
				log.style.transform = '';
				for (const li of shots) {
					li.style.transform = li.style.filter = '';
					li.classList.remove('is-now');
				}
			}
			// sizes come from CSS and each photo's ratio, so they are right before any photo loads
			centres = shots.map(li => li.offsetLeft + li.offsetWidth / 2);
			if (on) share();
			render();
			follow();
		};

		shots.forEach((li, i) => {
			const jump = () => {
				if (!section.classList.contains('is-carousel')) move(marks[i]);
			};
			li.addEventListener('pointerenter', jump);
			li.addEventListener('focus', () => {
				if (!section.classList.contains('is-carousel')) return jump();
				// for the keyboard only: coming back to the tab focuses a photo again, and must not scroll
				if (li.matches(':focus-visible') && Math.round(place) !== i) go(i);
			});
		});
		// dragging the strip scrolls the page, which moves the strip
		log.addEventListener('pointerdown', e => {
			if (e.button || !section.classList.contains('is-carousel')) return;
			e.preventDefault();
			grab = { id: e.pointerId, x: e.clientX, y: scrollY, shot: e.target.closest('li'), moved: false };
			log.setPointerCapture(e.pointerId);
		});
		log.addEventListener('pointermove', e => {
			if (!grab || e.pointerId !== grab.id) return;
			const dx = e.clientX - grab.x;
			if (!grab.moved && Math.abs(dx) < 6) return;
			grab.moved = true;
			scrollTo({ top: grab.y - dx * pace, behavior: 'instant' });
		});
		const drop = e => {
			if (!grab || e.pointerId !== grab.id) return;
			// a drag settles on the nearest photo, a click goes to the one clicked
			if (grab.moved) go(Math.round(place));
			else if (e.type === 'pointerup' && grab.shot) go(shots.indexOf(grab.shot));
			grab = null;
		};
		log.addEventListener('pointerup', drop);
		log.addEventListener('pointercancel', drop);

		addEventListener('scroll', ask, { passive: true });
		carousel.addEventListener('change', redraw);
		new ResizeObserver(redraw).observe(box);
		new ResizeObserver(redraw).observe(log);
		document.fonts.ready.then(redraw);
	}

	// the later deferred scripts have run by DOMContentLoaded, so their hooks exist
	document.addEventListener('DOMContentLoaded', () => {
		kit.kinabalu = loadJson('/resources/home/kinabalu.json');
		// the opening alone uses the finer summit heights and the map of Malaysia, and manages without them
		Promise.all([kit.kinabalu, ...['/resources/home/kinabalu-summit.json', '/resources/home/malaysia.json'].map(url => loadJson(url).catch(() => null))]).then(([data, fine, land]) => {
			startMap({ ...data, fine, land });
			startProfile(data);
		}).catch(error => {
			console.error(error);
			root.classList.remove('is-scrub');
			$('.profile').hidden = true;
			$('.flight').hidden = true;
		});
		if (kit.startTech) kit.startTech();
	});
})();
