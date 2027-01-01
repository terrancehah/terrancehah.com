// The flight that leads to Kinabalu: after the intro, a plane crosses a map of Malaysia
// from KL to Kota Kinabalu, and the map closes in on the spot where the 3D mountain opens.
// home-opening.js calls draw() on every frame of it, or still() once on a page that does not move.
(() => {
	const kit = globalThis.Draft;
	const { $, clamp, ramp } = kit;

	kit.startFlight = (land, { upsample, contour }) => {
		const map = $('.flight-map');
		const ctx = map.getContext('2d');
		const helloBox = $('.hello');
		const layer = $('.flight');
		const claim = $('.flight .claim');
		const last = $('.hello .who');
		const passage = [...document.querySelectorAll('.passage .claim')];
		const TONE = { paper: '#F2F2F0', land: '#E5E5E0', coast: '#C8C8C4', line: '#A3A39E', edge: '#6E6E69', ink: '#1F1F1E', trail: '#E8621A' };
		// the two airports, and the mountain's gate
		const KL = [101.7099, 2.7456];
		const KK = [116.0515, 5.9372];
		const KM = 1632;
		const { west, east, south, north } = land ? land.bounds : { west: 99, east: 120, south: 0.5, north: 8 };
		// without the map data the flight still runs, over blank paper
		const g = land && upsample(land.grid, land.cols, land.rows);
		const at = (x, y) => [west + x / (g.cols - 1) * (east - west), -(north - y / (g.rows - 1) * (north - south))];
		const trace = (level, closed) => {
			const path = new Path2D();
			for (const line of g ? contour(g, level, closed) : []) {
				if (line.pts.length < 16) continue;
				for (let i = 0; i < line.pts.length; i += 2) path[i ? 'lineTo' : 'moveTo'](...at(line.pts[i], line.pts[i + 1]));
				if (line.closed) path.closePath();
			}
			return path;
		};
		const ground = trace(0.5, true);
		const coast = trace(0.5, false);
		const heights = [200, 500, 900, 1400, 2000].map(level => trace(level, false));
		const malaysia = new Path2D();
		for (const ring of land ? land.malaysia : []) {
			ring.forEach(([x, y], i) => malaysia[i ? 'lineTo' : 'moveTo'](x, -y));
			malaysia.closePath();
		}
		const ease = t => t * t * (3 - 2 * t);
		const began = performance.now();
		// the orange line beside the intro: in the page, so the browser scrolls it with the words
		const svg = (name, attrs, parent) => {
			const node = document.createElementNS('http://www.w3.org/2000/svg', name);
			for (const key in attrs) node.setAttribute(key, attrs[key]);
			return parent.appendChild(node);
		};
		let lead = null;

		const shape = (pts, t) => {
			const n = (pts.length - 1) * t;
			const out = pts.slice(0, Math.floor(n) + 1);
			const i = Math.floor(n);
			if (i < pts.length - 1) out.push(pts[i].map((v, k) => v + (pts[i + 1][k] - v) * (n - i)));
			return out;
		};
		const bow = (a, b, lift) => Array.from({ length: 81 }, (_, i) => {
			const t = i / 80;
			return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + 4 * lift * t * (1 - t)];
		});
		const route = bow(KL, KK, 1.1);

		function dashed(pts) {
			if (pts.length < 2) return;
			ctx.beginPath();
			pts.forEach((q, i) => ctx[i ? 'lineTo' : 'moveTo'](q[0], q[1]));
			ctx.strokeStyle = TONE.trail;
			ctx.lineWidth = 2;
			ctx.lineJoin = 'round';
			ctx.setLineDash([7, 5]);
			ctx.stroke();
			ctx.setLineDash([]);
		}

		// `within`: the width a label must stay inside
		function name(text, [x, y], side, alpha, within) {
			if (alpha <= 0) return;
			ctx.globalAlpha = alpha;
			ctx.font = '400 13px "Spline Sans Mono", ui-monospace, monospace';
			ctx.textBaseline = 'middle';
			ctx.textAlign = side === 'left' || side === 'corner' ? 'right' : side === 'right' ? 'left' : 'center';
			let tx = side === 'left' ? x - 12 : side === 'right' ? x + 12 : x;
			if (within && ctx.textAlign === 'center') {
				const half = ctx.measureText(text).width / 2 + 6;
				tx = clamp(tx, half, within - half);
			}
			const ty = side === 'below' ? y + 20 : side === 'above' || side === 'corner' ? y - 20 : y;
			ctx.lineJoin = 'round';
			ctx.lineWidth = 4;
			ctx.strokeStyle = TONE.paper;
			ctx.strokeText(text, tx, ty);
			ctx.fillStyle = TONE.ink;
			ctx.fillText(text, tx, ty);
			ctx.globalAlpha = 1;
		}

		function spot([x, y], alpha) {
			ctx.globalAlpha = alpha;
			ctx.beginPath();
			ctx.arc(x, y, 4.5, 0, Math.PI * 2);
			ctx.fillStyle = TONE.paper;
			ctx.fill();
			ctx.strokeStyle = TONE.trail;
			ctx.lineWidth = 2;
			ctx.stroke();
			ctx.globalAlpha = 1;
		}

		// seen from above, nose to the right
		const plane = new Path2D('M15 0C15 1.6 12 2 9 2L4 2L-2 11L-5 11L-2.4 2L-8 2L-10.5 5L-13 5L-11.4 0L-13 -5L-10.5 -5L-8 -2L-2.4 -2L-5 -11L-2 -11L4 -2L9 -2C12 -2 15 -1.6 15 0Z');

		// z: pixels to a degree; x, y: where 0° E, 0° N falls
		function paint(z, x, y, dpr, shown) {
			ctx.globalAlpha = shown;
			ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * x, dpr * y);
			ctx.lineJoin = 'round';
			ctx.strokeStyle = TONE.coast;
			ctx.lineWidth = 1 / z;
			ctx.stroke(coast);
			// the neighbours' coasts fade out where the map data ends
			ctx.globalCompositeOperation = 'destination-out';
			ctx.globalAlpha = 1;
			for (const [x0, y0, x1, y1] of [[west, 0, west + 1.6, 0], [east, 0, east - 1.2, 0], [0, -south, 0, -south - 1], [0, -north, 0, -north + 0.9]]) {
				const fade = ctx.createLinearGradient(x0, y0, x1, y1);
				fade.addColorStop(0, '#000');
				fade.addColorStop(1, 'rgb(0 0 0 / 0)');
				ctx.fillStyle = fade;
				ctx.fillRect(west - 1, -north - 1, east - west + 2, north - south + 2);
			}
			ctx.globalCompositeOperation = 'source-over';
			ctx.globalAlpha = shown;
			ctx.save();
			ctx.clip(malaysia);
			ctx.fillStyle = TONE.land;
			ctx.fill(ground);
			ctx.strokeStyle = TONE.line;
			ctx.lineWidth = 0.8 / z;
			for (const path of heights) ctx.stroke(path);
			ctx.strokeStyle = TONE.edge;
			ctx.lineWidth = 1.4 / z;
			ctx.stroke(coast);
			ctx.restore();
		}

		function summit([x, y], alpha) {
			ctx.globalAlpha = alpha;
			ctx.beginPath();
			ctx.moveTo(x, y - 8);
			ctx.lineTo(x + 7, y + 5);
			ctx.lineTo(x - 7, y + 5);
			ctx.closePath();
			ctx.fillStyle = TONE.ink;
			ctx.fill();
			ctx.globalAlpha = 1;
		}

		// the finished flight, for the page that does not move
		function still(peak) {
			const W = map.clientWidth;
			const H = map.clientHeight;
			if (!W || !H) return;
			const dpr = Math.min(2, devicePixelRatio || 1);
			map.width = Math.round(W * dpr);
			map.height = Math.round(H * dpr);
			const small = W < 700;
			const z = Math.min(W * 0.94 / 20.2, H * 0.94 / 7.1);
			const x = W / 2 - 109.6 * z;
			const y = H / 2 + 4.25 * z;
			const to = q => [x + q[0] * z, y - q[1] * z];
			paint(z, x, y, dpr, 1);
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.globalAlpha = 1;
			dashed(route.map(to));
			dashed(bow(KK, peak, 0.05).map(to));
			spot(to(KL), 1);
			spot(to(KK), 1);
			summit(to(peak), 1);
			name('Kuala Lumpur', to(KL), small ? 'below' : 'left', 1, W);
			name('Kota Kinabalu', to(KK), small ? 'below' : 'corner', 1, W);
			name('Mount Kinabalu', to(peak), small ? 'above' : 'right', 1, W);
		}

		function draw(o) {
			const { y, W, H, dpr, hello, length, model, relief } = o;
			const b = (y - hello) / length;
			// how far the stage still is below the top of the screen
			const off = Math.max(0, hello - y);
			layer.style.visibility = b >= 1 ? 'hidden' : '';
			const u = ramp(b, 0.68, 1);
			o.sheet.style.visibility = u > 0 ? 'visible' : 'hidden';
			if (b >= 1) {
				o.sheet.style.clipPath = '';
				o.canvas.style.transform = '';
				return 1;
			}
			if (map.width !== Math.round(W * dpr) || map.height !== Math.round(H * dpr)) {
				map.width = Math.round(W * dpr);
				map.height = Math.round(H * dpr);
			}
			const small = W < 700;
			const text = claim.getBoundingClientRect();
			const textTop = text.top - layer.getBoundingClientRect().top;
			const area = small ? [textTop + text.height + 10, H - o.bar - 16] : [32, textTop - 20];
			const start = small ? W / 9.5 : Math.min(W * 0.92 / 20.2, (area[1] - area[0]) / 7.1);
			const t = ease(ramp(b, 0.08, 0.5));
			const road = ease(ramp(b, 0.52, 0.62));
			// the camera: whole map on wide screens; on a phone it follows the plane
			const middle = [W / 2, (area[0] + area[1]) / 2];
			const look = small ? [103.3 + (114.6 - 103.3) * t, 4.3 + 0.9 * t] : [109.6, 4.25];
			const peak = o.lonLat;
			const before = [middle[0] + (peak[0] - look[0]) * start, middle[1] - (peak[1] - look[1]) * start];
			const end = o.scale * model.fit;
			const z = start * (end / start) ** ease(u);
			const go = ease(ramp(u, 0, 0.55));
			const P = [before[0] + (model.x - before[0]) * go, before[1] + (model.y - before[1]) * go];
			const to = q => [P[0] + (q[0] - peak[0]) * z, P[1] - (q[1] - peak[1]) * z];

			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.clearRect(0, 0, map.width, map.height);
			const shown = 1 - ramp(u, 0.45, 0.75);
			if (shown > 0) paint(z, P[0] - peak[0] * z, P[1] + peak[1] * z, dpr, shown);
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.globalAlpha = 1;

			const kl = to(KL);
			const kk = to(KK);
			// from the end of the intro's last line, past the two sentences and down to KL
			if (u < 0.4) {
				const range = document.createRange();
				range.selectNodeContents(last);
				const rects = [...range.getClientRects()];
				const a = rects[rects.length - 1];
				// both measured from the stage's top edge, which the intro ends at
				const box = helloBox.getBoundingClientRect();
				const from = [a.right - box.left + 14, a.top - box.bottom + a.height * 0.58];
				const early = ramp(performance.now() - began, 1300, 2500);
				if (early < 1) o.request();
				// where KL sits before the plane leaves; the line then travels with the map
				const sight = small ? [103.3, 4.3] : look;
				const rest = [middle[0] + (KL[0] - sight[0]) * start, middle[1] - (KL[1] - sight[1]) * start];
				const cubic = (p0, p1, p2, p3) => Array.from({ length: 41 }, (_, i) => {
					const k = i / 40;
					const m = 1 - k;
					return [0, 1].map(j => m * m * m * p0[j] + 3 * m * m * k * p1[j] + 3 * m * k * k * p2[j] + k * k * k * p3[j]);
				});
				const said = passage.map(node => node.getBoundingClientRect());
				let way;
				if (small) {
					// down the right margin, clear of the words, then across to KL
					const edge = W - 14;
					const foot = Math.max(from[1] + 60, textTop + text.height + 10);
					way = cubic(from, [edge, from[1]], [edge, from[1] + 10], [edge, from[1] + 50])
						.concat(cubic([edge, from[1] + 50], [edge, (from[1] + foot) / 2], [edge, (from[1] + foot) / 2], [edge, foot]).slice(1),
							cubic([edge, foot], [edge, foot + (rest[1] - foot) * 0.5], [rest[0], rest[1] - (rest[1] - foot) * 0.6], rest).slice(1));
				} else {
					// down the right of both sentences, then back across to KL
					const range = document.createRange();
					const right = Math.max(...passage.map(node => {
						range.selectNodeContents(node);
						return range.getBoundingClientRect().right;
					}));
					const side = Math.min(W - 40, right - box.left + 72);
					const top = said[0].top - box.bottom;
					const foot = said[said.length - 1].bottom - box.bottom;
					way = cubic(from, [from[0] + (side - from[0]) * 0.8, from[1] + 6], [side, from[1] + (top - from[1]) * 0.25], [side, top])
						.concat(cubic([side, top], [side, (top + foot) / 2], [side, (top + foot) / 2], [side, foot]).slice(1),
							cubic([side, foot], [side, foot + (rest[1] - foot) * 0.75], [rest[0], foot + (rest[1] - foot) * 0.35], rest).slice(1));
				}
				way = way.map(q => [kl[0] + (q[0] - rest[0]) * z / start, kl[1] + (q[1] - rest[1]) * z / start]);
				// on a phone the map slides under the words, so the line already flown lifts away first
				if (small) way = way.slice(Math.min(way.length - 1, Math.round(way.length * ramp(t, 0, 0.05))));
				// drawn a little way at first, to say there is more below
				ctx.globalAlpha = 1 - ramp(u, 0.2, 0.4);
				// then its tip keeps to the same height on the screen, whatever the scroll
				const tip = H * (0.62 + 0.3 * ramp(y, hello * 0.75, hello)) - off;
				let drawn = 0;
				let gone = 0;
				for (let i = 1; i < way.length; i++) {
					const step = Math.hypot(way[i][0] - way[i - 1][0], way[i][1] - way[i - 1][1]);
					const part = clamp(Math.max((110 * ease(early) - gone) / (step || 1), (tip - way[i - 1][1]) / (Math.max(0.01, way[i][1] - way[i - 1][1]))), 0, 1);
					drawn += part;
					gone += step;
					if (part < 1) break;
				}
				const pts = shape(way, off ? drawn / (way.length - 1) : 1);
				dashed(pts);
				ctx.globalAlpha = 1;
				if (off) {
					// the same points on both sides of the stage's top edge, so the dashes meet there
					if (!lead) {
						const host = svg('svg', { class: 'lead-line', 'aria-hidden': 'true' }, helloBox);
						lead = {
							line: svg('path', { fill: 'none', stroke: TONE.trail, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-dasharray': '7 5' }, host),
							dot: svg('circle', { r: 4.5, fill: TONE.trail }, host)
						};
					}
					const down = box.height;
					lead.line.setAttribute('d', 'M' + pts.map(q => q[0].toFixed(2) + ' ' + (q[1] + down).toFixed(2)).join('L'));
					lead.dot.setAttribute('cx', from[0]);
					lead.dot.setAttribute('cy', from[1] + down);
					lead.dot.setAttribute('opacity', ramp(early, 0, 0.15));
				}
			}

			const line = route.map(to);
			const flown = shape(line, t);
			dashed(flown);
			const way = bow(KK, peak, 0.05).map(to);
			if (road > 0) dashed(shape(way, road));
			const names = 1 - ramp(u, 0, 0.25);
			spot(kl, 1);
			name('Kuala Lumpur', kl, small ? 'below' : 'left', names);
			if (t > 0.97) spot(kk, 1);
			name('Kota Kinabalu', kk, small ? 'below' : 'corner', ramp(t, 0.9, 1) * names);
			if (road > 0) {
				summit(to(peak), ramp(road, 0.8, 1) * (1 - ramp(u, 0.1, 0.35)));
				name('Mount Kinabalu', to(peak), small ? 'above' : 'right', ramp(road, 0.8, 1) * names);
			}
			const aloft = ramp(b, 0.02, 0.1) * (1 - ramp(b, 0.49, 0.53));
			if (aloft > 0) {
				const tip = flown[flown.length - 1];
				const i = Math.min(line.length - 2, Math.floor(t * (line.length - 1)));
				ctx.save();
				ctx.globalAlpha = aloft;
				ctx.translate(tip[0], tip[1]);
				ctx.rotate(Math.atan2(line[i + 1][1] - line[i][1], line[i + 1][0] - line[i][0]));
				ctx.scale(1.15, 1.15);
				ctx.lineJoin = 'round';
				ctx.lineWidth = 5;
				ctx.strokeStyle = TONE.paper;
				ctx.stroke(plane);
				ctx.fillStyle = TONE.ink;
				ctx.fill(plane);
				ctx.restore();
				name((Math.round(KM * t / 10) * 10).toLocaleString('en') + ' km', tip, 'above', aloft * ramp(t, 0.04, 0.1) * (1 - ramp(t, 0.9, 0.97)));
			}

			if (!u) return 0;
			// the mountain grows out of its place on the map, and its green opens over everything
			const k = z / end;
			o.canvas.style.transformOrigin = model.x + 'px ' + model.y + 'px';
			o.canvas.style.transform = 'translate(' + (P[0] - model.x) + 'px,' + (P[1] - model.y) + 'px) scale(' + k + ')';
			const lift = k * model.above * 0.3;
			const own = k * relief.radius * model.fit * 1.16;
			const all = Math.hypot(Math.max(P[0], W - P[0]), Math.max(P[1], H - P[1])) + H * 0.1;
			const open = ease(ramp(u, 0.6, 0.97));
			o.sheet.style.clipPath = 'circle(' + (own + Math.max(0, all - own) * open).toFixed(1) + 'px at ' + P[0].toFixed(1) + 'px ' + (P[1] - lift).toFixed(1) + 'px)';
			return Math.max(0.0001, Math.min(u, 0.9999));
		}
		return { draw, still };
	};
})();
