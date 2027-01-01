/* TNBYY camphike: a wireframe of the real terrain, three days passing over it, then it lies flat and becomes the bridge. */
(function () {
	'use strict';

	const kit = globalThis.Draft;
	const { upsample, contour } = kit.geo;
	const { $, css, clamp, ramp, loadJson } = kit;

	const DEG = Math.PI / 180;
	const KM = 111.1;
	const TRAIL = '#FF8A3D';
	const ease = p => p * p * (3 - 2 * p);
	const lerp = (a, b, p) => a + (b - a) * p;

	// ---------- Geometry shared with the bridge ----------

	const cache = new WeakMap();
	function prepare(data) {
		let c = cache.get(data);
		if (c) return c;
		const { north, south, east, west } = data.bounds;
		const K = Math.cos(4.72 * DEG);
		const lats = data.trail.map(p => p[0]);
		const lons = data.trail.map(p => p[1]);
		const lat = (Math.min(...lats) + Math.max(...lats)) / 2;
		const lon = (Math.min(...lons) + Math.max(...lons)) / 2;
		const full = upsample(data.grid, data.cols, data.rows);
		// the same grid turned so that north points right, for tall screens
		const turned = { cols: full.rows, rows: full.cols, v: new Float32Array(full.v.length) };
		for (let v = 0; v < turned.rows; v++) {
			for (let u = 0; u < turned.cols; u++) turned.v[v * turned.cols + u] = full.v[(full.rows - 1 - u) * full.cols + v];
		}
		c = {
			full, turned,
			kmX: (east - west) * K * KM, kmY: (north - south) * KM,
			// world coordinates are kilometres east and north of the middle of the trail
			world: (la, lo) => [(lo - lon) * K * KM, (la - lat) * KM],
			west: (west - lon) * K * KM, south: (south - lat) * KM, east: (east - lon) * K * KM, north: (north - lat) * KM
		};
		cache.set(data, c);
		return c;
	}

	// straight from above, north up on wide screens and to the right on tall ones
	function flatView(data, W, H) {
		const c = prepare(data);
		const tall = W < H;
		const grid = tall ? c.turned : c.full;
		const spanX = tall ? c.kmY : c.kmX;
		const spanY = tall ? c.kmX : c.kmY;
		const uc = tall ? -c.south : -c.west;
		const vc = tall ? -c.west : c.north;
		const s = Math.max(W / spanX, H / spanY);
		const ox = Math.min(0, Math.max(W - spanX * s, W / 2 - uc * s));
		const oy = Math.min(0, Math.max(H - spanY * s, H * 0.44 - vc * s));
		const cw = spanX * s / (grid.cols - 1);
		const ch = spanY * s / (grid.rows - 1);
		const psi = tall ? -Math.PI / 2 : 0;
		const Cx = ox + uc * s;
		const Cy = oy + vc * s;

		const x0 = clamp(Math.floor(-ox / cw), 0, grid.cols - 2);
		const x1 = clamp(Math.ceil((W - ox) / cw), 1, grid.cols - 1);
		const y0 = clamp(Math.floor(-oy / ch), 0, grid.rows - 2);
		const y1 = clamp(Math.ceil((H - oy) / ch), 1, grid.rows - 1);
		const sub = { cols: x1 - x0 + 1, rows: y1 - y0 + 1, v: new Float32Array((x1 - x0 + 1) * (y1 - y0 + 1)) };
		for (let y = 0; y < sub.rows; y++) sub.v.set(grid.v.subarray((y0 + y) * grid.cols + x0, (y0 + y) * grid.cols + x0 + sub.cols), y * sub.cols);
		const left = ox + x0 * cw;
		const top = oy + y0 * ch;

		// yields between levels, so the work can be spread over idle moments
		function* linesOf(g, gx, gy, step) {
			const out = [];
			let min = Infinity;
			let max = -Infinity;
			for (const v of g.v) {
				min = Math.min(min, v);
				max = Math.max(max, v);
			}
			for (let level = Math.ceil(min / step) * step; level < max; level += step) {
				for (const line of contour(g, level, false)) {
					const pts = line.pts.map((v, i) => (i % 2 ? gy + v * ch : gx + v * cw));
					out.push({ pts, closed: line.closed, value: level, strong: level % 500 === 0 });
				}
				yield;
			}
			return out;
		}
		// where a world point lands in the flat map
		const place = (x, y) => [Cx + s * (x * Math.cos(psi) - y * Math.sin(psi)), Cy - s * (x * Math.sin(psi) + y * Math.cos(psi))];
		return {
			W, H, s, psi, Cx, Cy, sub, left, top, cw, ch,
			lineSteps: step => linesOf(sub, left, top, step),
			allLineSteps: step => linesOf(grid, ox, oy, step),
			heightAt: (x, y) => {
				const i = clamp(Math.round((x - left) / cw), 0, sub.cols - 1);
				const j = clamp(Math.round((y - top) / ch), 0, sub.rows - 1);
				return sub.v[j * sub.cols + i];
			},
			place,
			trail: data.trail.map(p => place(...c.world(p[0], p[1])))
		};
	}

	const strokePath = (ctx, pts) => {
		ctx.beginPath();
		pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
		ctx.stroke();
	};

	// the flat map: the mesh ends on this picture and the bridge starts from it
	function* paintSteps(ctx, view, lines) {
		const thin = css('--contour');
		const thick = css('--contour-index');
		ctx.lineJoin = 'round';
		ctx.lineCap = 'round';
		let n = 0;
		for (const line of lines) {
			if (++n % 40 === 0) yield;
			ctx.beginPath();
			for (let i = 0; i < line.pts.length; i += 2) ctx.lineTo(line.pts[i], line.pts[i + 1]);
			if (line.closed) ctx.closePath();
			ctx.strokeStyle = line.strong ? thick : thin;
			ctx.lineWidth = line.strong ? 1.3 : 0.8;
			ctx.stroke();
		}
		ctx.strokeStyle = TRAIL;
		ctx.lineWidth = 2.5;
		strokePath(ctx, view.trail);
	}
	function paintFlat(ctx, view, lines) {
		const steps = paintSteps(ctx, view, lines);
		while (!steps.next().done);
	}

	kit.trek = { flatView, paintFlat, paintSteps };
	if (typeof document === 'undefined') return;
	kit.tnbyy = loadJson('/resources/home/tnbyy.json');

	// ---------- The pinned section ----------

	// Tok Nenek's height goes under its name: in one line it would cover the way back
	const SUMMITS = [['tokNenek', 'Tok Nenek\n1,916 m'], ['bubu', 'Bubu, 1,974 m'], ['yongYap', 'Yong Yap, 2,168 m']];
	const RISE = 1.4;
	const BASE = 900;
	const TILT = 60 * DEG;

	// The stretch of scroll each photo takes: marks are [stop, scroll position]. The photos never
	// stop on the way; only the last view stays still before the ground tilts.
	function walk(photos, end, line, winH, H) {
		const centres = photos.map(img => img.offsetTop + img.offsetHeight / 2);
		// the last stop lifts only as far as it must for the link under the photos to show
		const last = centres[centres.length - 1];
		centres.push(Math.max(last, end.offsetTop + end.offsetHeight + 8 - (winH - line)));
		let y = H * 0.1;
		const marks = [[0, 0], [0, y]];
		const arrive = [0];
		let after = 0;
		for (let i = 1; i < centres.length; i++) {
			const home = i === centres.length - 1;
			if (home) after = y;
			// one pixel of scroll per pixel of list; the walk home gets its own stretch
			y += Math.max(centres[i] - centres[i - 1], home ? H * 0.25 : 1);
			arrive.push(y);
			marks.push([i, y]);
			if (home) marks.push([i, y += H * 0.2]);
		}
		return { centres, marks, arrive, after, y };
	}
	const lengthOf = (y, H) => Math.round(y + H * 1.15 + H * 0.16 + H) + 'px';

	// The section takes its final height at once, from the photos' reserved sizes: waiting for the
	// map data would move everything below it
	if (document.documentElement.classList.contains('is-scrub')) {
		const section = $('.jungle');
		section.classList.add('is-ready');
		const items = [...section.querySelectorAll('li.shot, li.days-end')];
		const winH = $('.trek-window').getBoundingClientRect().height;
		const H = $('.jungle-map').clientHeight;
		if (H) section.style.height = lengthOf(walk(items.slice(0, -1).map(li => li.querySelector('img')), items[items.length - 1], winH * 0.5, winH, H).y, H);
	}

	function start(data) {
		const section = $('.jungle');
		const bridge = $('.bridge');
		const stage = $('.trek');
		const canvas = $('.jungle-map');
		const head = $('.trek-head');
		const pane = $('.trek-window');
		const list = $('.days');
		const items = [...list.querySelectorAll('li.shot, li.days-end')];
		const end = items[items.length - 1];
		const photos = items.slice(0, -1).map(li => li.querySelector('img'));
		const reel = $('.trek-reel');
		const ticks = [...document.querySelectorAll('.trek-ticks li')];
		const ctx = canvas.getContext('2d');
		const geo = prepare(data);
		const scrub = () => document.documentElement.classList.contains('is-scrub');

		// "bubu:yongYap:0.75", "tokNenek", "0" or "end" -> kilometres along the loop
		const kmOf = spec => {
			if (spec === 'end') return data.km[data.km.length - 1];
			const [a, b, t] = spec.split(':');
			const from = a in data.stops ? data.stops[a] : +a;
			return b ? from + (data.stops[b] - from) * +t : from;
		};
		const indexAt = km => {
			let i = 1;
			while (i < data.km.length - 1 && data.km[i] < km) i++;
			return i;
		};
		const heightAt = (lat, lon) => {
			const { north, south, east, west } = data.bounds;
			const x = clamp((lon - west) / (east - west) * (data.cols - 1), 0, data.cols - 1.001);
			const y = clamp((north - lat) / (north - south) * (data.rows - 1), 0, data.rows - 1.001);
			const i = Math.floor(x);
			const k = Math.floor(y) * data.cols + i;
			const u = x - i;
			const g = data.grid;
			return lerp(lerp(g[k], g[k + 1], u), lerp(g[k + data.cols], g[k + data.cols + 1], u), y - Math.floor(y));
		};
		const route = data.trail.map(p => [...geo.world(p[0], p[1]), heightAt(p[0], p[1])]);
		const pointAt = km => {
			const i = indexAt(km);
			const t = clamp((km - data.km[i - 1]) / (data.km[i] - data.km[i - 1] || 1), 0, 1);
			return route[i - 1].map((v, n) => lerp(v, route[i][n], t));
		};
		const stops = items.map(li => {
			const km = kmOf(li.dataset.km);
			const [x, y] = pointAt(km);
			// a gentle turn that brings the place in towards the middle of the screen
			return { km, psi: clamp(x * y / 40, -0.4, 0.4), day: +li.dataset.day };
		});

		let W = 0;
		let H = 0;
		let dpr = 1;
		let flat = null;
		let mesh = null;
		// the ground drawn by the graphics chip where there is one; `mesh` is the fallback
		let terrain = null;
		let meshKey = '';
		let flatLines = null;
		let tiltLines = null;
		let job = null;
		let preparedFor = '';
		const decoded = new WeakSet();
		let layout = null;
		let ground = '';
		let cols = 0;
		let rows = 0;
		let nodes = null;
		let near = null;
		let frame = 0;
		let day = 1;
		let active = 0;
		let drawn = '';
		const now = { km: stops[0].km, psi: stops[0].psi };

		function sampleMesh() {
			cols = W < 700 ? 56 : 92;
			rows = W < 700 ? 40 : 66;
			nodes = new Float32Array((cols + 1) * (rows + 1) * 3);
			const { north, south, east, west } = data.bounds;
			for (let j = 0; j <= rows; j++) {
				for (let i = 0; i <= cols; i++) {
					const lat = south + (north - south) * j / rows;
					const lon = west + (east - west) * i / cols;
					let m = 0;
					// a small average keeps the mesh calm
					for (const [di, dj, w] of [[0, 0, 4], [-1, 0, 1], [1, 0, 1], [0, -1, 1], [0, 1, 1]]) {
						m += w * heightAt(lat + dj * (north - south) / rows * 0.5, lon + di * (east - west) / cols * 0.5);
					}
					nodes.set([...geo.world(lat, lon), m / 8], (j * (cols + 1) + i) * 3);
				}
			}
		}

		// camera: psi turns the ground, theta is the tilt from straight above
		function camera(e) {
			const small = W < 700;
			const L = layout;
			// on a wide screen the highest summit keeps clear of the dates, and the route's end stays in view
			const head = (L ? L.headBottom : H * 0.45) + 60;
			const S = small ? W / 11.6 : Math.min(W * 0.58 / 14, H / 13, Math.max(H / 23, (H - 36 - head) / 8.1));
			const cx = small ? W * 0.5 : W * 0.34;
			const cy = small ? L.mountain : Math.max(H * 0.69, head + 3.6 * S);
			// turn the short way round to the flat heading
			let from = now.psi;
			while (from - flat.psi > Math.PI) from -= 2 * Math.PI;
			while (flat.psi - from > Math.PI) from += 2 * Math.PI;
			const theta = TILT * (1 - e);
			return {
				psi: lerp(from, flat.psi, e), theta, persp: (1 - e) / 45,
				S: lerp(S, flat.s, e), cx: lerp(cx, flat.Cx, e), cy: lerp(cy, flat.Cy, e)
			};
		}
		function projector(c) {
			const cos = Math.cos(c.psi);
			const sin = Math.sin(c.psi);
			const ct = Math.cos(c.theta);
			const st = Math.sin(c.theta);
			return (x, y, m) => {
				const z = (m - BASE) / 1000 * RISE;
				const xr = x * cos - y * sin;
				const yr = x * sin + y * cos;
				const k = 1 / Math.max(0.35, 1 + c.persp * (yr * st - z * ct));
				return [c.cx + c.S * xr * k, c.cy - c.S * (yr * ct + z * st) * k, yr];
			};
		}

		// low, middle and high ground
		const SLOPES = ['#35745A', '#68AB8B', '#B6E0C6'];
		const SHADES = 8;
		const FADES = 5;
		let inks = null;
		const mix = (a, b, p) => {
			const n = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
			const x = n(a);
			const y = n(b);
			return 'rgb(' + x.map((v, i) => Math.round(lerp(v, y[i], p))).join(',') + ')';
		};

		// hidden lines go by painting strips far to near; one stroke per colour per strip
		function paintMesh(c) {
			const key = [c.psi.toFixed(4), c.theta.toFixed(4), c.S.toFixed(2), c.cx.toFixed(1), c.cy.toFixed(1)].join();
			if (key === meshKey) return;
			meshKey = key;
			const g = mesh.getContext('2d');
			g.setTransform(dpr, 0, 0, dpr, 0, 0);
			g.fillStyle = ground;
			g.fillRect(0, 0, W, H);
			const project = projector(c);
			const count = (cols + 1) * (rows + 1);
			const px = new Float32Array(count);
			const py = new Float32Array(count);
			const far = new Float32Array(count);
			for (let k = 0; k < count; k++) {
				const p = project(nodes[k * 3], nodes[k * 3 + 1], nodes[k * 3 + 2]);
				px[k] = p[0];
				py[k] = p[1];
				far[k] = p[2];
			}
			const alongI = Math.sin(c.psi) * geo.kmX / cols;
			const alongJ = Math.cos(c.psi) * geo.kmY / rows;
			const byI = Math.abs(alongI) > Math.abs(alongJ);
			const outer = byI ? cols : rows;
			const inner = byI ? rows : cols;
			const outerFar = byI ? alongI : alongJ;
			const innerFar = byI ? alongJ : alongI;
			const id = (a, b) => (byI ? b * (cols + 1) + a : a * (cols + 1) + b);
			const paths = Array.from({ length: SHADES * FADES }, () => []);
			const seg = (p, q) => {
				if ((px[p] < 0 && px[q] < 0) || (px[p] > W && px[q] > W) || (py[p] < 0 && py[q] < 0) || (py[p] > H && py[q] > H)) return;
				const m = (nodes[p * 3 + 2] + nodes[q * 3 + 2]) / 2;
				const shade = Math.round(ramp(m, 500, 1950) * (SHADES - 1));
				const fade = Math.round(ramp((far[p] + far[q]) / 2, 10, -3) * (FADES - 1));
				paths[shade * FADES + fade].push(p, q);
			};
			g.lineWidth = W < 700 ? 0.8 : 0.9;
			g.fillStyle = ground;
			for (let o = 0; o < outer; o++) {
				const a = outerFar > 0 ? outer - 1 - o : o;
				const behind = outerFar > 0 ? a + 1 : a;
				const front = outerFar > 0 ? a : a + 1;
				g.beginPath();
				for (let b = 0; b <= inner; b++) g.lineTo(px[id(behind, b)], py[id(behind, b)]);
				for (let b = inner; b >= 0; b--) g.lineTo(px[id(front, b)], py[id(front, b)]);
				g.closePath();
				g.fill();
				for (const list of paths) list.length = 0;
				for (let n = 0; n < inner; n++) {
					const b = innerFar > 0 ? inner - 1 - n : n;
					// the near edge belongs to the next strip, whose fill would halve it
					seg(id(behind, b), id(behind, b + 1));
					seg(id(behind, b), id(front, b));
					if (o === outer - 1) seg(id(front, b), id(front, b + 1));
				}
				seg(id(behind, inner), id(front, inner));
				for (let k = 0; k < paths.length; k++) {
					const list = paths[k];
					if (!list.length) continue;
					g.strokeStyle = inks[k];
					g.beginPath();
					for (let n = 0; n < list.length; n += 2) {
						g.moveTo(px[list[n]], py[list[n]]);
						g.lineTo(px[list[n + 1]], py[list[n + 1]]);
					}
					g.stroke();
				}
			}
		}

		// the map is cleared around the letters themselves, so no line crosses a name
		function label(text, x, y, alpha, clear) {
			ctx.font = '400 13px "Spline Sans Mono", ui-monospace, monospace';
			ctx.textBaseline = 'middle';
			ctx.textAlign = 'left';
			const w = ctx.measureText(text).width;
			const left = x + 12 + w > (W < 700 ? W - 8 : W * 0.54) ? x - 12 - w : x + 12;
			const at = clamp(left, 8, W - w - 8);
			ctx.globalAlpha = alpha;
			if (clear) {
				ctx.lineWidth = 13;
				ctx.lineJoin = ctx.lineCap = 'round';
				ctx.strokeStyle = ctx.fillStyle = ground;
				ctx.strokeText(text, at, y);
				ctx.fillText(text, at, y);
			} else {
				ctx.fillStyle = css('--night-text');
				ctx.fillText(text, at, y);
			}
			ctx.globalAlpha = 1;
		}

		function summits(project, alpha) {
			const spots = SUMMITS.map(([stop, name]) => [...project(...pointAt(data.stops[stop])).slice(0, 2), name]);
			// every clearing first, so one name's clearing never covers another
			const lines = (name, px, py, clearing) => name.split('\n').forEach((text, i) => label(text, px, py - 10 + i * 17, alpha, clearing));
			for (const [px, py, name] of spots) lines(name, px, py, true);
			for (const [px, py, name] of spots) {
				ctx.globalAlpha = alpha;
				ctx.beginPath();
				ctx.moveTo(px, py - 8);
				ctx.lineTo(px + 7, py + 5);
				ctx.lineTo(px - 7, py + 5);
				ctx.closePath();
				ctx.strokeStyle = css('--night-text');
				ctx.lineWidth = 1.6;
				ctx.stroke();
				lines(name, px, py);
			}
		}

		function ground3d(c, mesh, contour) {
			terrain.draw({
				W, H, dpr, c, base: BASE, rise: RISE, width: W < 700 ? 0.8 : 0.9, mesh, contour,
				colors: { ground, mesh: SLOPES, thin: css('--contour'), thick: css('--contour-index') }
			});
		}

		// q runs 0..1 over the handover: words leave, then the ground lies down
		function draw(q) {
			const e = ease(ramp(q, 0.12, 0.92));
			const ui = 1 - ramp(q, 0, 0.28);
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.globalAlpha = 1;
			ctx.fillStyle = ground;
			ctx.fillRect(0, 0, W, H);
			if (e >= 1) {
				paintFlat(ctx, flat, flatLines);
				return;
			}
			const c = camera(e);
			const project = projector(c);
			const toMesh = 1 - ramp(e, 0.4, 0.95);
			const toContour = ramp(e, 0.2, 0.85);
			if (terrain) {
				ground3d(c, toMesh, toContour);
				ctx.drawImage(terrain.canvas, 0, 0, W, H);
			} else {
				paintMesh(c);
				ctx.globalAlpha = toMesh;
				ctx.drawImage(mesh, 0, 0, W, H);
			}
			if (!terrain && toContour > 0) {
				const cos = Math.cos(flat.psi);
				const sin = Math.sin(flat.psi);
				const thin = css('--contour');
				const thick = css('--contour-index');
				ctx.globalAlpha = toContour;
				ctx.lineJoin = 'round';
				ctx.lineCap = 'round';
				for (const line of tiltLines) {
					ctx.beginPath();
					for (let i = 0; i < line.pts.length; i += 2) {
						const xr = (line.pts[i] - flat.Cx) / flat.s;
						const yr = (flat.Cy - line.pts[i + 1]) / flat.s;
						const p = project(xr * cos + yr * sin, -xr * sin + yr * cos, line.value);
						ctx.lineTo(p[0], p[1]);
					}
					if (line.closed) ctx.closePath();
					ctx.strokeStyle = line.strong ? thick : thin;
					ctx.lineWidth = line.strong ? 1.3 : 0.8;
					ctx.stroke();
				}
			}
			ctx.globalAlpha = 1;

			const spot = pointAt(now.km);
			const at = indexAt(now.km);
			const screen = p => project(p[0], p[1], p[2] + 12);
			const done = route.slice(0, at).concat([spot]).map(screen);
			const rest = [spot].concat(route.slice(at)).map(screen);
			ctx.strokeStyle = TRAIL;
			ctx.lineCap = 'round';
			ctx.lineJoin = 'round';
			ctx.lineWidth = 1.8;
			ctx.setLineDash([6, 6]);
			ctx.globalAlpha = lerp(0.8, 1, e);
			strokePath(ctx, rest);
			ctx.setLineDash([]);
			ctx.globalAlpha = 1;
			ctx.lineWidth = lerp(3.5, 2.5, e);
			strokePath(ctx, done);
			if (ui > 0) {
				summits(project, ui);
				const p = screen(spot);
				ctx.globalAlpha = ui;
				ctx.beginPath();
				ctx.arc(p[0], p[1], 7, 0, Math.PI * 2);
				ctx.fillStyle = TRAIL;
				ctx.fill();
				ctx.strokeStyle = '#FFF4EA';
				ctx.lineWidth = 2.5;
				ctx.stroke();
				ctx.globalAlpha = 1;
			}
		}

		function still() {
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.fillStyle = ground;
			ctx.fillRect(0, 0, W, H);
			paintFlat(ctx, flat, flatLines);
			summits((x, y) => flat.place(x, y), 1);
		}

		// the counter turns through a few digits before it lands
		function showDay(next) {
			if (next === day) return;
			const strip = document.createElement('span');
			const digits = [day, 7, 4, 9, 5, next];
			for (const n of digits) {
				const d = document.createElement('span');
				d.textContent = n;
				strip.append(d);
			}
			reel.replaceChildren(strip);
			strip.getBoundingClientRect();
			strip.style.transform = 'translateY(-' + (digits.length - 1) + 'em)';
			day = next;
			ticks.forEach((t, i) => t.classList.toggle('is-on', i === next - 1));
		}

		// the costly part of the scene, done ahead of time in slices
		function* prepareScene() {
			flat = flatView(data, W, H);
			yield;
			flatLines = yield* flat.lineSteps(100);
			tiltLines = yield* flat.allLineSteps(100);
			if (!scrub()) return;
			yield;
			sampleMesh();
			yield;
			if (!terrain) return;
			terrain.mesh(nodes, cols, rows);
			yield;
			// the contours back from the flat map to kilometres on the ground
			const cos = Math.cos(flat.psi);
			const sin = Math.sin(flat.psi);
			terrain.contours(tiltLines.map(line => {
				const pts = new Float32Array(line.pts.length);
				for (let i = 0; i < pts.length; i += 2) {
					const xr = (line.pts[i] - flat.Cx) / flat.s;
					const yr = (flat.Cy - line.pts[i + 1]) / flat.s;
					pts[i] = xr * cos + yr * sin;
					pts[i + 1] = -xr * sin + yr * cos;
				}
				return { ...line, pts };
			}));
			yield;
			// drawn once, unseen: the chip's first drawing takes a third of a second, which would stop a scroll later
			ground3d(camera(0.5), 1, 1);
			if (!near) terrain.drop();
			yield;
		}
		const ready = () => job && job.done;

		function ensure() {
			const key = [W, H, dpr, scrub()].join();
			if (key === preparedFor) return;
			preparedFor = key;
			if (job) job.dead = true;
			job = kit.sliced(prepareScene(), render);
		}

		// what to show once the scene is ready
		function render() {
			if (near === false || !canvas.width) return;
			if (!scrub()) return still();
			drawn = '';
			draw(progress().q);
		}

		// decoded before it scrolls in, so no frame waits for a photo
		function warm(from) {
			for (const li of items.slice(from, from + 4)) {
				const img = li.querySelector('img');
				if (!img || decoded.has(img)) continue;
				decoded.add(img);
				img.loading = 'eager';
				if (img.decode) img.decode().catch(() => decoded.delete(img));
			}
		}

		function progress() {
			const y = -section.getBoundingClientRect().top;
			return { y, q: clamp((y - layout.handFrom) / layout.handSpan, 0, 1) };
		}

		// where the scroll has got to: the list point at the reading line, the dot and the turn
		function at(y) {
			const knots = layout.knots;
			let i = 1;
			while (i < knots.length - 1 && knots[i].y < y) i++;
			const a = knots[i - 1];
			const b = knots[i];
			const f = clamp((y - a.y) / (b.y - a.y || 1), 0, 1);
			return { i, f, c: lerp(a.c, b.c, f), km: lerp(a.km, b.km, f), psi: lerp(a.psi, b.psi, f) };
		}

		// move the photos; the dot, the turn and the day all follow the same scroll position
		function place(y, q) {
			const here = at(y);
			now.km = here.km;
			now.psi = here.psi;
			const out = ramp(q, 0, 0.28);
			list.style.transform = 'translate3d(0,' + (layout.line - here.c).toFixed(1) + 'px,0)';
			head.style.opacity = pane.style.opacity = 1 - out;
			head.style.transform = 'translateX(' + (-48 * out).toFixed(1) + 'px)';
			pane.style.transform = 'translateX(' + (48 * out).toFixed(1) + 'px)';
			head.style.visibility = pane.style.visibility = out >= 1 ? 'hidden' : '';
			// a day starts when its first photo reaches the reading line
			let next = 0;
			layout.arrive.forEach((from, i) => {
				if (y >= from - 1) next = i;
			});
			end.style.opacity = y >= layout.after - 1 ? 1 : 0;
			if (y > -H) warm(next);
			active = next;
			showDay(stops[next].day);
		}

		function tick() {
			frame = 0;
			if (!near || !layout || !scrub()) return;
			const { y, q } = progress();
			place(y, q);
			// jumped straight here before the idle work was through
			const box = section.getBoundingClientRect();
			if (!ready() && box.top < innerHeight && box.bottom > 0) job.finish();
			const key = [q, now.km, now.psi].join();
			if (ready() && key !== drawn) {
				drawn = key;
				draw(q);
			}
		}
		function request() {
			if (near && !frame) frame = requestAnimationFrame(tick);
		}

		// everything that depends on where the photos sit in the list
		const signature = () => [pane.getBoundingClientRect().height, head.getBoundingClientRect().height, end.offsetTop, ...photos.map(img => img.offsetTop + ':' + img.offsetHeight)].join();

		function measure() {
			const box = stage.getBoundingClientRect();
			const window_ = pane.getBoundingClientRect();
			const winTop = window_.top - box.top;
			const winH = window_.height;
			const line = winH * 0.5;
			const { centres, marks, arrive, after, y } = walk(photos, end, line, winH, H);
			const knots = marks.map(([i, y]) => ({ y, c: centres[i], km: stops[i].km, psi: stops[i].psi }));
			const headBottom = head.getBoundingClientRect().bottom - box.top;
			layout = {
				headBottom,
				line, knots, arrive, after, handFrom: y, handSpan: H * 1.15,
				// on short phones the highest summit's name must stay clear of the heading
				mountain: Math.max(headBottom + (winTop - headBottom) * 0.55, headBottom + (W < 700 ? 60 : 44) + 3.6 * W / 11.6),
				sig: signature()
			};
			section.style.height = lengthOf(y, H);
		}

		// something still changed size: lay out again and keep the reader on the same photo
		function relayout() {
			// Safari tries other sizes on a page it has put in the background: nobody is reading then
			if (!layout || !scrub() || document.hidden || signature() === layout.sig) return;
			const box = section.getBoundingClientRect();
			const inside = box.top < 0 && box.bottom > H;
			const here = inside && at(-box.top);
			const handed = inside ? -box.top - layout.handFrom : 0;
			measure();
			const next = section.getBoundingClientRect();
			const docTop = next.top + scrollY;
			if (here) {
				const a = layout.knots[here.i - 1];
				const b = layout.knots[here.i];
				homeScroll.to(docTop + (handed > 0 ? layout.handFrom + handed : lerp(a.y, b.y, here.f)));
			} else homeScroll.keep();
			drawn = '';
			cover();
			request();
		}

		// the bridge waits, unseen, until it sits exactly over the flat map
		function cover() {
			bridge.classList.toggle('is-live', bridge.getBoundingClientRect().top <= 0.5);
		}

		function allocate() {
			canvas.width = Math.round(W * dpr);
			canvas.height = Math.round(H * dpr);
			if (mesh) {
				mesh.width = canvas.width;
				mesh.height = canvas.height;
			}
			meshKey = drawn = '';
			if (ready()) render();
		}
		function drop() {
			cancelAnimationFrame(frame);
			frame = 0;
			drawn = '';
			canvas.width = canvas.height = 0;
			if (mesh) mesh.width = mesh.height = 0;
			if (terrain) terrain.drop();
		}

		// laid out even when far off, so the page keeps one height
		function build() {
			cancelAnimationFrame(frame);
			frame = 0;
			drawn = '';
			end.style.opacity = '';
			list.style.transform = head.style.transform = pane.style.transform = '';
			head.style.opacity = pane.style.opacity = head.style.visibility = pane.style.visibility = '';
			W = canvas.clientWidth;
			H = canvas.clientHeight;
			if (!W || !H) return;
			dpr = Math.min(window.devicePixelRatio || 1, 2);
			ground = css('--paper');
			if (!scrub()) {
				layout = null;
				ensure();
				allocate();
				return;
			}
			if (terrain === null) {
				terrain = kit.glTerrain ? kit.glTerrain(() => {
					terrain = false;
					build();
				}) : null;
				// false: tried, and not to be had
				terrain ||= false;
			}
			mesh = terrain ? null : mesh || document.createElement('canvas');
			inks = [];
			for (let s = 0; s < SHADES; s++) {
				const p = s / (SHADES - 1);
				const colour = p < 0.6 ? mix(SLOPES[0], SLOPES[1], p / 0.6) : mix(SLOPES[1], SLOPES[2], (p - 0.6) / 0.4);
				const hex = '#' + colour.match(/\d+/g).map(n => (+n).toString(16).padStart(2, '0')).join('');
				for (let d = 0; d < FADES; d++) inks.push(mix(ground, hex, lerp(0.38, 1, d / (FADES - 1))));
			}

			measure();
			cover();
			const { y, q } = progress();
			place(y, q);
			ensure();
			if (near === false) drop();
			else allocate();
		}

		// keyboard users: bring a focused link to the reading line. Only right after the Tab key, never
		// for a click or a link already in view: the page must not move by itself
		let tabbed = -Infinity;
		addEventListener('keydown', event => {
			if (event.key === 'Tab') tabbed = performance.now();
		}, true);
		list.addEventListener('focusin', event => {
			const li = event.target.closest('li');
			if (!layout || !scrub() || !li || performance.now() - tabbed > 300) return;
			pane.scrollTop = 0;
			const box = event.target.getBoundingClientRect();
			const inView = box.top > 0 && box.bottom < H && progress().y >= layout.after && progress().q < 0.1;
			if (inView || !event.target.matches(':focus-visible')) return;
			const y = layout.arrive[items.indexOf(li)];
			homeScroll.to(section.getBoundingClientRect().top + scrollY + y);
		});

		section.classList.add('is-ready');
		// sizes are reserved in the CSS; this catches whatever still moves, such as late fonts
		const resized = new ResizeObserver(relayout);
		resized.observe(list);
		for (const img of photos) {
			img.addEventListener('load', relayout);
			img.addEventListener('error', relayout);
		}
		addEventListener('scroll', () => {
			if (scrub()) cover();
			request();
		}, { passive: true });
		new IntersectionObserver(entries => {
			const next = entries[entries.length - 1].isIntersecting;
			if (next === near) return;
			near = next;
			// the bitmaps are only held while the section is close
			if (!near) drop();
			else if (!layout && scrub()) build();
			else {
				allocate();
				warm(active);
				request();
			}
		}, { rootMargin: '100% 0px' }).observe(section);
		let size = '';
		let queued = 0;
		new ResizeObserver(() => {
			const next = canvas.clientWidth + 'x' + canvas.clientHeight;
			if (next === size) return;
			size = next;
			cancelAnimationFrame(queued);
			queued = requestAnimationFrame(build);
		}).observe(canvas);
		cover();
		// late fonts change the text heights and the summit names
		const settled = () => {
			if (!layout) return build();
			relayout();
			if (ready()) render();
		};
		document.fonts.load('400 13px "Spline Sans Mono"').then(settled, settled);
	}

	kit.tnbyy.then(start).catch(error => {
		console.error(error);
		$('.jungle-map').hidden = true;
		$('.jungle').classList.remove('is-ready');
		$('.jungle').style.height = '';
	});
})();
