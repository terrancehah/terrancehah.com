// Pacey: the readiness radar and two training charts, made by one pencil in front
// of the visitor, with rough.js, the library the app’s own charts are drawn with.
// Each held step is a function of one number, its own seconds: time moves it,
// scrolling on pushes it forward, and at the end of the hold it is rubbed out.
(function () {
	'use strict';

	const section = document.querySelector('section.pacey');
	if (!section) return;
	const root = document.documentElement;
	const plate = document.querySelector('section.plate');
	const still = matchMedia('(prefers-reduced-motion: reduce)');
	const motion = () => root.classList.contains('is-scrub') && !still.matches;
	const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
	const NS = 'http://www.w3.org/2000/svg';
	// the same version and address the Pacey page loads
	const loadRough = () => import('https://cdn.jsdelivr.net/npm/roughjs@4.6.6/+esm');

	const $ = selector => section.querySelector(selector);
	const box = $('.pm-radar');
	const svg = box.querySelector('.pm-sketch');
	const note = box.querySelector('.pm-note');
	const card = $('.pm-radar-card');
	const layoutBox = $('.pm-step');
	const charts = $('.pm-charts');
	const wide = matchMedia('(min-width: 48rem)');
	const beside = matchMedia('(min-width: 60rem) and (min-aspect-ratio: 5/4)');
	const desk = matchMedia('(min-width: 64rem)');
	const underline = $('.pm-underline path');

	// clockwise from the top, as in the app
	const NAMES = [['Lactate', 'Threshold'], ['Aerobic', 'Endurance'], ['Running', 'Economy'], ['Strength', 'Durability'], ['VO₂max', 'Speed'], ['Fatigue', 'Resistance']];
	const SCORES = [6, 7, 6, 6, 7, 6];
	// the app’s light theme
	const TONES = ['#cc3a2e', '#3f7b4f', '#d08a12', '#3b6fb6', '#457b9d', '#2e9a7e'];
	const WEB = 'rgba(69,123,157,0.32)';
	const BLUE = 'rgba(69,123,157,0.85)';
	const SHADE = 'rgba(69,123,157,0.34)';
	const GREY = 'rgba(100,110,120,0.6)';
	const GREY_SHADE = 'rgba(100,110,120,0.22)';
	const RED = '#b8402f';
	const PENCIL_INK = 'rgba(60,66,76,0.5)';
	const PALE = '#e9eef8';
	// stand-in shapes the chart tries while it “loads”
	const TRIES = [[4, 8, 5, 9, 4, 7], [8, 5, 9, 4, 6, 3], [5, 9, 4, 7, 8, 6], [9, 4, 7, 5, 3, 8], [5, 8, 7, 4, 8, 4]];

	// a fixed “random” number, so the same hand makes the same marks every time
	const noise = i => {
		const v = Math.sin((i + 1) * 12.9898) * 43758.5453;
		return v - Math.floor(v);
	};

	// ---------- Handwriting ----------

	let letterCount = 0;
	// split a node’s own words into letters, once. Screen readers keep the plain text.
	function split(node) {
		const letters = [];
		const said = [];
		for (const child of [...node.childNodes]) {
			if (child.nodeType !== 3 || !child.textContent.trim()) continue;
			said.push(child.textContent.trim());
			const shown = document.createElement('span');
			shown.setAttribute('aria-hidden', 'true');
			child.textContent.trim().split(/\s+/).forEach((word, w) => {
				if (w) shown.appendChild(document.createTextNode(' '));
				const holder = document.createElement('span');
				holder.className = 'pm-word';
				for (const ch of word) {
					const letter = document.createElement('span');
					letter.className = 'pm-ch';
					letter.textContent = ch;
					const n = letterCount++;
					// the wobble of a hand stays on the page
					letter.style.transform = 'translateY(' + (noise(n) * 2 - 1).toFixed(2) + 'px) rotate(' + (noise(n + 700) * 2.4 - 1.2).toFixed(2) + 'deg)';
					holder.appendChild(letter);
					letters.push(letter);
				}
				shown.appendChild(holder);
			});
			node.insertBefore(shown, child);
			node.removeChild(child);
		}
		const plain = document.createElement('span');
		plain.className = 'pm-sr';
		plain.textContent = said.join(' ');
		node.appendChild(plain);
		return letters;
	}

	// letters follow one another at `rate` a second; returns when the last is done
	function write(step, letters, at, rate) {
		letters.forEach((node, i) => step.writes.push({ node, at: at + i / rate, dur: 1 / rate, last: null }));
		return at + letters.length / rate;
	}

	// ---------- The pencil and the paper ----------

	let pen = null;

	// straight 45° strokes inside a shape with no dents, for when there is no library
	function hatching(pts, gap) {
		const sums = pts.map(p => p[0] + p[1]);
		const ops = [];
		for (let c = Math.min(...sums) + gap / 2; c < Math.max(...sums); c += gap) {
			const hits = [];
			pts.forEach((p, i) => {
				const q = pts[(i + 1) % pts.length];
				const a = p[0] + p[1];
				const b = q[0] + q[1];
				if ((a <= c) !== (b <= c)) hits.push([p[0] + (q[0] - p[0]) * (c - a) / (b - a), p[1] + (q[1] - p[1]) * (c - a) / (b - a)]);
			});
			if (hits.length > 1) ops.push({ op: 'move', data: hits[0] }, { op: 'lineTo', data: hits[1] });
		}
		return { type: 'fillSketch', ops };
	}

	// without the library everything is simply ruled
	function plainPen() {
		const path = points => ({ sets: [{ type: 'path', ops: points.map((p, i) => ({ op: i ? 'lineTo' : 'move', data: p })) }] });
		const around = (x, y, w, h) => Array.from({ length: 24 }, (_, i) => [x + Math.cos(i * Math.PI / 12) * w / 2, y + Math.sin(i * Math.PI / 12) * h / 2]);
		return {
			line: (x1, y1, x2, y2) => path([[x1, y1], [x2, y2]]),
			polygon: (pts, o) => ({ sets: [hatching(pts, o.hachureGap)] }),
			ellipse: (x, y, w, h, o) => ({ sets: [hatching(around(x, y, w, h), o.hachureGap), path(around(x, y, w, h).concat([[x + w / 2, y]])).sets[0]] })
		};
	}

	// each pass of the pencil, as its own path
	function passes(drawable) {
		const out = [];
		for (const set of drawable.sets) {
			for (const op of set.ops) {
				if (op.op === 'move') out.push('M' + op.data.map(n => n.toFixed(1)).join(' '));
				else if (out.length) out[out.length - 1] += (op.op === 'lineTo' ? 'L' : 'C') + op.data.map(n => n.toFixed(1)).join(' ');
			}
		}
		return out;
	}

	const el = (name, parent) => {
		const node = document.createElementNS(NS, name);
		parent.appendChild(node);
		return node;
	};

	// tip at 0,0, the rubber at the far end. The box holds all of it, shadow included: Safari leaves
	// bits behind when something moves that is drawn outside its own box
	const PENCIL = '<svg width="96" height="32" viewBox="-4 -16 96 32"><g class="pm-tool">' +
		'<path d="M2 3 16 -3H71Q75 -3 75 3T71 9H16Z" fill="#000" opacity="0.22"/>' +
		'<path d="M0 0 14 -6V6Z" fill="#e8c9a0"/><path d="M0 0 5 -2.2V2.2Z" fill="#23262b"/>' +
		'<path d="M14 -6H56V6H14Z" fill="#f2c230"/><path d="M14 -2H56V2H14Z" fill="#dfae1c"/>' +
		'<path d="M56 -6H63V6H56Z" fill="#b9bfc6"/><path d="M63 -6H69Q73 -6 73 0T69 6H63Z" fill="#e58a8a"/></g></svg>';

	// One held step: its drawing on a timeline, and the pencil that makes it
	function makeStep(track) {
		const hold = track.querySelector('.pm-hold');
		const pencil = document.createElement('div');
		pencil.className = 'pm-pencil';
		pencil.setAttribute('aria-hidden', 'true');
		pencil.innerHTML = PENCIL;
		hold.appendChild(pencil);
		return { track, hold, pencil, end: 0, rub: false, off: false, strokes: [], groups: [], writes: [], items: [], began: null, t: 0, shown: null, erased: null };
	}

	function reset(step) {
		step.strokes = [];
		step.groups = [];
		step.writes = [];
	}

	function group(step, parent, show) {
		const node = el('g', parent);
		step.groups.push({ node, show, opacity: null });
		return node;
	}

	function path(step, parent, d, colour, width, at, dur) {
		const node = el('path', parent);
		node.setAttribute('d', d);
		node.setAttribute('pathLength', '1');
		node.style.stroke = colour;
		node.style.strokeWidth = width;
		if (dur) step.strokes.push({ node, svg: node.ownerSVGElement, at, dur, last: null });
	}

	// draw a shape’s passes, one after another across `dur` seconds
	function sketch(step, parent, drawables, colour, width, at, dur, upwards) {
		const all = [].concat(drawables).flatMap(passes);
		// shading can be scribbled from the foot of the shape to its head
		if (upwards) all.sort((a, b) => parseFloat(b.split(' ')[1]) - parseFloat(a.split(' ')[1]));
		all.forEach((d, i) => path(step, parent, d, colour, width, at + (dur || 0) * i / all.length, dur && dur / all.length));
	}

	const line = (p, q, seed) => pen.line(p[0], p[1], q[0], q[1], { seed });
	const shade = (pts, seed, gap, weight, angle) => pen.polygon(pts, { seed, stroke: 'none', fill: 'black', fillStyle: 'hachure', hachureGap: gap, fillWeight: weight, hachureAngle: angle === undefined ? -41 : angle });
	const loop = (cx, cy, rx, ry) => Array.from({ length: 49 }, (_, k) => {
		const p = k / 48;
		const a = -2.2 + p * (Math.PI * 2 + 0.35);
		const loose = 0.98 + 0.06 * p;
		return (k ? 'L' : 'M') + (cx + Math.cos(a) * rx * loose).toFixed(1) + ' ' + (cy + Math.sin(a) * ry * loose).toFixed(1);
	}).join('');

	// the sheet’s pencilled edge
	function frameCard(step, sheet, at, dur) {
		const frame = sheet.querySelector('.pm-frame');
		const W = sheet.offsetWidth;
		const H = sheet.offsetHeight;
		frame.textContent = '';
		// one clean line, a little inside the edge
		const [l, t, r, b] = [9, 9, W - 9, H - 9];
		path(step, frame, 'M' + (l + 4) + ' ' + t + 'H' + (r - 4) + 'Q' + r + ' ' + t + ' ' + r + ' ' + (t + 4) + 'V' + (b - 4) + 'Q' + r + ' ' + b + ' ' + (r - 4) + ' ' + b + 'H' + (l + 4) + 'Q' + l + ' ' + b + ' ' + l + ' ' + (b - 4) + 'V' + (t + 4) + 'Q' + l + ' ' + t + ' ' + (l + 4) + ' ' + t + 'Z', PENCIL_INK, 1.2, at, dur);
	}

	// the paper behind a sheet, and what holds it to the desk
	function dress(sheet, fixing) {
		const paper = document.createElement('div');
		paper.className = 'pm-paper';
		paper.setAttribute('aria-hidden', 'true');
		const sheetFace = document.createElement('i');
		paper.appendChild(sheetFace);
		sheet.appendChild(paper);
		const held = document.createElement('div');
		held.className = fixing;
		held.setAttribute('aria-hidden', 'true');
		sheet.appendChild(held);
	}

	// a short arrow beside a margin note, pointing at its sheet
	const ARROWS = {
		up: ['M22 30Q12 18 20 4', 'M13 11 20 4 25 13'],
		down: ['M20 2Q30 14 22 28', 'M15 21 22 28 28 19'],
		left: ['M38 12Q22 6 4 18', 'M13 10 4 18 16 21']
	};
	function arrow(step, margin, way, at) {
		const old = margin.querySelector('.pm-arrow');
		if (old) old.remove();
		const drawing = document.createElementNS(NS, 'svg');
		drawing.setAttribute('class', 'pm-arrow is-' + way);
		drawing.setAttribute('viewBox', '0 0 40 32');
		drawing.setAttribute('aria-hidden', 'true');
		margin.appendChild(drawing);
		ARROWS[way].forEach((d, i) => path(step, drawing, d, PALE, 2.2, at + i * 0.18, i ? 0.12 : 0.18));
		return at + 0.3;
	}

	// ---------- What gets written ----------

	const radarTrack = $('.pm-track-radar');
	const [mileTrack, paceTrack] = section.querySelectorAll('.pm-track-chart');
	const radarStep = makeStep(radarTrack);
	const mileStep = makeStep(mileTrack);
	const paceStep = makeStep(paceTrack);
	const steps = [radarStep, mileStep, paceStep];

	const link = $('.pm-links a');
	const words = {
		title: split($('h2')), line: split($('.pm-line')), link: split(link),
		side: split($('.pm-cap-side')), caption: split($('.pm-cap-card')), note: split(note)
	};
	const linkLine = document.createElementNS(NS, 'svg');
	linkLine.setAttribute('class', 'pm-link-line');
	linkLine.setAttribute('viewBox', '0 0 100 10');
	linkLine.setAttribute('preserveAspectRatio', 'none');
	linkLine.setAttribute('aria-hidden', 'true');
	link.appendChild(linkLine);
	const linkStroke = el('path', linkLine);
	linkStroke.setAttribute('d', 'M2 6C28 3 62 8 98 4');
	linkStroke.setAttribute('pathLength', '1');

	const labels = NAMES.map(pair => {
		const span = document.createElement('span');
		span.className = 'pm-label';
		pair.forEach((word, i) => {
			if (i) span.appendChild(document.createElement('br'));
			span.appendChild(document.createTextNode(word));
		});
		span.setAttribute('aria-hidden', 'true');
		box.appendChild(span);
		return { span, letters: split(span) };
	});

	dress(card, 'pm-tape');

	function* buildRadar() {
		const step = radarStep;
		const W = box.clientWidth;
		if (!W) return;
		reset(step);
		// on phones it stays in view while the next card comes up
		step.rub = !small();
		const pad = wide.matches ? 28 : 20;
		const sizes = labels.map(l => [l.span.offsetWidth, l.span.offsetHeight]);
		const side = Math.max(sizes[1][0], sizes[2][0], sizes[4][0], sizes[5][0]);
		// what the words around it leave of one screen, if it is to be held there
		const chrome = 48 + sizes[0][1] + sizes[3][1];
		const spare = fit(step, beside.matches ? card : layoutBox, box);
		const tallest = Math.floor((spare - chrome) / 2);
		if (tallest < 56) unhold(step);
		const most = tallest < 56 ? clamp(window.innerHeight * 0.34, 150, 220) : Math.min(tallest, 220);
		// side labels tuck above and below their corners, so the web can be wide
		const R = Math.floor(Math.min(Math.max((W / 2 - side * 0.75) / 0.866, 56), most));

		// room for the note beside the ringed label: shrink it a little, or lean the web left
		const rx = sizes[0][0] / 2 + 12;
		const reach = rx * 1.04;
		const limit = W + pad - 6;
		const slack = pad - 6;
		note.style.fontSize = '';
		const over = extra => W / 2 + reach + extra + note.offsetWidth - limit;
		for (const size of ['20px', '18px']) if (over(6) > slack) note.style.fontSize = size;
		const noteW = note.offsetWidth;
		const noteH = note.offsetHeight;
		// 36px between ring and words is the shortest arrow worth drawing
		const shift = over(36) <= slack ? Math.max(0, over(36)) : clamp(over(6), 0, slack);
		const cx = W / 2 - shift;
		// room above for the top label and the ring round it
		const cy = R + 26 + sizes[0][1];
		const H = Math.ceil(cy + R + 10 + sizes[3][1] + 12);
		box.style.minHeight = '0';
		box.style.height = H + 'px';
		const angle = i => i * Math.PI / 3;
		const point = (i, score) => [cx + Math.sin(angle(i)) * R * score / 10, cy - Math.cos(angle(i)) * R * score / 10];

		// the coach’s mark: one loose ellipse, closing a little past where it began
		const my = cy - R - 14 - sizes[0][1] / 2;
		const ry = sizes[0][1] / 2 + 8;
		const ring = Array.from({ length: 65 }, (_, k) => {
			const p = k / 64;
			const a = -2.2 + p * (Math.PI * 2 + 0.35);
			const loose = 0.985 + 0.05 * p;
			return [cx + Math.cos(a) * rx * loose, my + Math.sin(a) * ry * loose];
		});

		const at = labels.map(({ span: label }, i) => {
			const [w, h] = sizes[i];
			const [vx, vy] = point(i, 10);
			let x = cx - w / 2;
			let y = i === 0 ? vy - 14 - h : vy + 10;
			if (i % 3) {
				const upper = i === 1 || i === 5;
				x = vx > cx ? Math.min(W - w, vx - w * 0.25) : Math.max(-slack, vx - w * 0.75);
				y = upper ? vy - h - 10 : vy + 10;
				// an upper label keeps 6px under the ring
				if (upper) y = ring.reduce((low, p) => (p[0] > x - 6 && p[0] < x + w + 6 ? Math.max(low, p[1] + 6) : low), y);
			}
			label.style.left = Math.round(x) + 'px';
			label.style.top = Math.round(y) + 'px';
			return { x, y, w, h };
		});

		svg.textContent = '';
		yield;
		frameCard(step, card, 2.3, 0.5, 41);
		yield;
		const sides = (pts, seed) => pts.map((p, i) => line(p, pts[(i + 1) % 6], seed + i));
		const values = scores => scores.map((s, i) => point(i, s));
		const truth = values(SCORES);
		const boil = t => (t >= 7.9 && t < 8.5 ? 1 + Math.floor((t - 7.9) / 0.2) % 3 : 0);

		// four hands for the finished drawing: the first is drawn in, the rest only “boil”
		for (let v = 0; v < 4; v++) {
			const drawn = v === 0;
			const seed = 100 + v * 1000;
			const show = t => (boil(t) === v ? 1 : 0);

			const web = group(step, svg, show);
			for (let i = 0; i < 6; i++) sketch(step, web, line([cx, cy], point(i, 10), seed + i), WEB, 1, 2.8 + i * 0.03, drawn && 0.03);
			for (let ring = 1; ring <= 5; ring++) {
				const pts = values(Array(6).fill(ring * 2));
				sides(pts, seed + ring * 10).forEach((d, i) => sketch(step, web, d, WEB, 1, 3 + ((ring - 1) * 6 + i) * 0.017, drawn && 0.017));
			}

			yield;

			const shape = group(step, svg, t => (t >= 5.6 ? show(t) : 0));
			sketch(step, shape, sides(truth, seed + 70), BLUE, 2);
			const hatch = group(step, svg, t => (t >= 5.6 ? show(t) : 0));
			sketch(step, hatch, shade(truth, seed + 80, 8, 1), SHADE, 1, 5.6, drawn && 0.55);

			yield;
			const dots = group(step, svg, show);
			truth.forEach((p, i) => {
				const r = W < 420 ? 11 : 13;
				const dab = pen.ellipse(p[0], p[1], r, r, { seed: seed + 90 + i, fill: 'black', fillStyle: 'hachure', hachureGap: 2, fillWeight: 2 });
				const fill = { sets: dab.sets.filter(s => s.type !== 'path') };
				const rim = { sets: dab.sets.filter(s => s.type === 'path') };
				sketch(step, dots, fill, TONES[i], 2.2, 6.2 + i * 0.08, drawn && 0.05);
				sketch(step, dots, rim, '#fff', 2, 6.25 + i * 0.08, drawn && 0.015);
				sketch(step, dots, rim, TONES[i], 0.8, 6.25 + i * 0.08, drawn && 0.015);
			});
		}

		yield;
		// the chart trying shapes, each re-sketched; the last two linger like rubbed-out pencil
		for (const [k, scores] of TRIES.entries()) {
			const from = 3.6 + k * 0.3;
			const node = group(step, svg, t => {
				if (t < from || t >= 5.6) return 0;
				const age = Math.floor((Math.min(t, 5.19) - 3.6) / 0.3) - k;
				const o = age === 0 ? 1 : age === 1 ? 0.28 : age === 2 ? 0.12 : 0;
				if (t < 5.2) return o;
				// the shape it settles from goes at once, the ghosts fade
				return age === 0 ? 0 : o * (5.6 - t) / 0.4;
			});
			const pts = values(scores);
			sketch(step, node, sides(pts, 300 + k * 13), GREY, 1.6);
			sketch(step, node, shade(pts, 400 + k * 13, 8, 1), GREY_SHADE, 1);
			yield;
		}

		// 400 ms from the last try to the true scores
		for (let f = 0; f < 5; f++) {
			const e = 1 - (1 - (f + 1) / 6) ** 3;
			const mid = TRIES[TRIES.length - 1].map((s, i) => s + (SCORES[i] - s) * e);
			const node = group(step, svg, t => (t >= 5.2 && t < 5.6 && Math.floor((t - 5.2) / 0.08) === f ? 1 : 0));
			sketch(step, node, sides(values(mid), 170), BLUE, 2);
		}

		const round = ring.map((p, k) => (k ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
		const marks = group(step, svg, () => 1);
		path(step, marks, round, RED, 2.2, 6.7, 0.4);

		// the note sits beside the ring, clear of the label below it
		const ringRight = cx + reach;
		const length = Math.min(40, limit - noteW - ringRight - 12);
		const noteX = length >= 24 ? ringRight + 12 + length : ringRight + 6;
		const beneath = at[1];
		let mid = my;
		if (noteX + noteW + 6 > beneath.x) mid = Math.min(mid, beneath.y - 8 - noteH / 2);
		note.style.right = 'auto';
		note.style.left = Math.round(noteX) + 'px';
		note.style.top = Math.round(mid - noteH / 2) + 'px';

		// one gentle arc from the words to the ring, and a two-stroke head along its end
		if (length >= 24) {
			const end = [ringRight + 6, my];
			const start = [noteX - 6, mid + 2];
			const bend = [(start[0] + end[0]) / 2, Math.min(start[1], end[1]) - length * 0.24];
			const f = p => p[0].toFixed(1) + ' ' + p[1].toFixed(1);
			path(step, marks, 'M' + f(start) + 'Q' + f(bend) + ' ' + f(end), RED, 2.2, 7.55, 0.15);
			const back = Math.atan2(bend[1] - end[1], bend[0] - end[0]);
			[back - 0.55, back + 0.55].forEach((a, i) => path(step, marks, 'M' + f(end) + 'L' + f([end[0] + Math.cos(a) * 8, end[1] + Math.sin(a) * 8]), RED, 2.2, 7.7 + i * 0.05, 0.05));
		}


		// the order one pencil works in
		write(step, words.line, 0.55, 40);
		write(step, words.link, 1.9, 36);
		step.strokes.push({ node: linkStroke, svg: linkLine, at: 2.18, dur: 0.14, last: null });
		let t = 3.5;
		labels.forEach(l => (t = write(step, l.letters, t, 46) + 0.02));
		write(step, words.note, 7.1, 40);
		write(step, beside.matches ? words.side : words.caption, 7.95, 42);
		// the caption that is not on show is simply there
		for (const node of beside.matches ? words.caption : words.side) node.style.visibility = node.style.clipPath = '';
	}

	// ---------- The two training charts ----------

	const AXIS = 'rgba(86,97,109,0.75)';
	const GRID = 'rgba(69,123,157,0.2)';
	const MILEAGE = [18.5, 22, 25.3, 28, 24.5, 31.2, 33, 29.8, 35.5, 38, 36.2, 22];
	const PACE = [12, 24, 40, 92, 22];
	// the app’s pace buckets; the second is race pace
	const PACE_TONES = ['196,75,75', '63,123,79', '204,182,42', '38,139,139', '69,123,157'];
	const PACE_TICKS = [['<4:45'], ['4:45–', '5:15'], ['5:15–', '5:45'], ['5:45–', '6:15'], ['>6:15']];

	function chart(name, options) {
		const sheet = $('.pm-' + name + '-card');
		const plot = $('.pm-' + name);
		const margin = $('.pm-margin-' + options.key);
		return Object.assign({ sheet, plot, margin, svg: plot.querySelector('.pm-sketch'), heading: split(sheet.querySelector('h3')), said: split(margin), texts: [] }, options);
	}

	const mileage = chart('mileage', {
		key: 'mile', values: MILEAGE, max: 46, step: 10, foot: 24, each: 0.15, skip: true, tones: null,
		ticks: MILEAGE.map((v, i) => ['W' + (i + 1)])
	});
	const pace = chart('pace', {
		key: 'pace', values: PACE, max: 100, step: 20, foot: 78, each: 0.34, tones: PACE_TONES, ticks: PACE_TICKS, title: 'Pace (min/km)', race: 1
	});
	dress(mileage.sheet, 'pm-tape');
	dress(pace.sheet, 'pm-pin');

	// draw one chart into `step`, starting at `from`; returns when its note is written
	function* buildChart(step, c, from, way) {
		const W = c.plot.clientWidth;
		const H = c.plot.clientHeight;
		const left = 30;
		const top = 24;
		const base = H - c.foot;
		const n = c.values.length;
		const slot = (W - left) / n;
		const y = v => base - (base - top) * v / c.max;
		c.svg.textContent = '';
		c.texts.forEach(node => node.remove());
		c.texts = [];

		function text(words, x, ty, at, extra, rate) {
			const span = document.createElement('span');
			span.className = 'pm-tick' + (extra ? ' ' + extra : '');
			span.setAttribute('aria-hidden', 'true');
			words.forEach((word, i) => {
				if (i) span.appendChild(document.createElement('br'));
				span.appendChild(document.createTextNode(word));
			});
			span.style.left = Math.round(x) + 'px';
			span.style.top = Math.round(ty) + 'px';
			c.plot.appendChild(span);
			c.texts.push(span);
			return write(step, split(span), at, rate || 90);
		}

		yield;
		write(step, c.heading, from, 36);
		frameCard(step, c.sheet, from + 0.45, 0.4, 60 + n);
		const ruled = group(step, c.svg, () => 1);
		sketch(step, ruled, line([left, top - 4], [left, base], 11), AXIS, 1.2, from + 0.85, 0.15);
		sketch(step, ruled, line([left, base], [W, base], 12), AXIS, 1.2, from + 1, 0.18);
		let t = from + 1.2;
		for (let v = 0, i = 0; v <= c.max; v += c.step, i++) {
			if (v) sketch(step, ruled, line([left, y(v)], [W, y(v)], 20 + i), GRID, 1, t, 0.07);
			t = text([String(v)], left - 6, y(v) - 8, t + 0.05, 'is-side');
		}
		t = text(['km'], 0, 0, t, 'is-unit');
		// narrow slots name every other week
		const skip = c.skip && slot < 34;
		c.ticks.forEach((words, i) => {
			if (!skip || i % 2 === 0) t = text(words, left + slot * (i + 0.5), base + 5, t, '', 110);
		});
		if (c.title) t = text([c.title], left + (W - left) / 2, H - 15, t, '', 60);

		yield;
		const bars = group(step, c.svg, () => 1);
		for (const [i, value] of c.values.entries()) {
			// no two bars by hand are alike
			const wide = slot * 0.64 * (1 + (noise(i + n) - 0.5) * 0.16);
			const x0 = left + slot * (i + 0.5) - wide / 2;
			const x1 = x0 + wide;
			const lean = (noise(i + 5 * n) - 0.5) * 3;
			const corners = [[x0, base], [x0 + lean, y(value)], [x1 + lean, y(value)], [x1, base]];
			const tone = c.tones ? c.tones[i] : '69,123,157';
			sketch(step, bars, [0, 1, 2].map(k => line(corners[k], corners[k + 1], 600 + i * 4 + k)), 'rgb(' + tone + ')', 1.4, t, c.each * 0.4);
			sketch(step, bars, shade(corners, 500 + i, 5, 1.8, -41 + (noise(i + 9 * n) - 0.5) * 34), 'rgba(' + tone + ',0.75)', 2, t + c.each * 0.4, c.each * 0.6, true);
			t += c.each;
			if (i % 2) yield;
		}

		const marks = group(step, c.svg, () => 1);
		if (c.race === undefined) {
			const peak = c.values.indexOf(Math.max(...c.values));
			const px = left + slot * (peak + 0.5);
			const py = y(c.values[peak]) - 12;
			t = text(['38 km'], px, py - 9, t + 0.1, 'is-peak', 24);
			path(step, marks, loop(px, py, 28, 12), RED, 2, t, 0.35);
		} else {
			const px = left + slot * (c.race + 0.5);
			const py = base + 44;
			t = text(['Race'], px, py - 8, t + 0.1, 'is-race', 24);
			path(step, marks, loop(px, py, 24, 11), '#2f6a40', 2, t, 0.35);
		}
		t = arrow(step, c.margin, way, t + 0.4);
		return write(step, c.said, t, 52);
	}

	// ---------- Layout ----------

	const held = step => step.track.classList.contains('is-held');
	const unhold = step => step.track.classList.remove('is-held');

	// ---------- The heading that stays ----------

	// While the steps are pinned the one h2 lives in a sticky strip of its own: it starts
	// on the space it left and glides to the top left as the first step is rubbed out.
	const heading = $('h2');
	const home = heading.parentNode;
	const title = document.createElement('div');
	const slot = document.createElement('div');
	title.className = 'pm-title';
	slot.className = 'pm-slot';
	slot.setAttribute('aria-hidden', 'true');
	// the strip the small heading needs, and its height in it
	const BAND = 56;
	const SMALL = 48;
	let kept = false;

	function keep(on) {
		if (on === kept) return;
		kept = on;
		section.classList[on ? 'add' : 'remove']('pm-kept');
		if (on) {
			slot.style.width = heading.offsetWidth + 'px';
			slot.style.height = heading.offsetHeight + 'px';
			home.insertBefore(slot, heading);
			title.appendChild(heading);
			section.insertBefore(title, section.firstChild);
		} else {
			home.insertBefore(heading, slot);
			heading.style.transform = '';
			slot.remove();
			title.remove();
		}
	}

	function glide() {
		if (!kept) return;
		const u = clamp((progress(radarStep) - 0.86) / 0.14, 0, 1);
		const e = u * u * (3 - 2 * u);
		const from = slot.getBoundingClientRect();
		const strip = title.getBoundingClientRect();
		const small = Math.min(1, SMALL / Math.max(1, heading.offsetHeight));
		const x = (from.left - strip.left) * (1 - e);
		const y = (from.top - strip.top) * (1 - e) + 4 * e;
		heading.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) scale(' + (1 + (small - 1) * e).toFixed(3) + ')';
		title.style.setProperty('--pm-u', e.toFixed(2));
	}

	// ---------- The orange line, and the pencil that brings it ----------

	// The heading and its underline are simply there, unless a pencil has just dropped out
	// of the thrown window: then it writes them. The underline runs right to left and curls
	// down into the gutter, where the page’s trail takes over.
	const FLY = 900;
	const WRITE = 220;
	const LINE = 750;
	const DOWN = 650;
	let flight = null;
	let curled = '';

	const small = () => root.clientWidth < 700;
	// the same gutter the trail runs in
	function gutterX() {
		if (small()) return 9;
		const wrap = document.querySelector('.hike .wrap');
		const edge = wrap ? wrap.getBoundingClientRect().left : 40;
		return Math.max(12, Math.round(edge - 28));
	}

	// the underline, in the heading’s own pixels, its end held at the gutter whatever the heading’s size
	function curl() {
		const drawing = underline.ownerSVGElement;
		const W = heading.offsetWidth;
		const H = heading.offsetHeight;
		if (!W || !drawing) return;
		const box = heading.getBoundingClientRect();
		const scale = box.width / W || 1;
		const band = drawing.clientHeight || 14;
		const y = band * 0.56;
		const end = (gutterX() - box.left) / scale;
		const r = Math.max(3, Math.min((small() ? 8 : 18) / scale, 5 - end));
		const key = [W, band, end.toFixed(1), r.toFixed(1), scale.toFixed(3)].join();
		if (key === curled) return;
		curled = key;
		const f = v => v.toFixed(1);
		drawing.setAttribute('viewBox', '0 0 ' + W + ' ' + band);
		underline.setAttribute('d', 'M' + f(W - 4) + ' ' + f(y - 1.5) +
			'C' + f(W * 0.7) + ' ' + f(y + 1.5) + ' ' + f(W * 0.34) + ' ' + f(y - 2.5) + ' 5 ' + f(y) +
			'C' + f(5 + (end + r - 5) * 0.34) + ' ' + f(y + 1.5) + ' ' + f(5 + (end + r - 5) * 0.67) + ' ' + f(y - 1) + ' ' + f(end + r) + ' ' + f(y) +
			'Q' + f(end) + ' ' + f(y) + ' ' + f(end) + ' ' + f(y + r));
		underline.style.strokeWidth = (2.6 / scale).toFixed(2);
		section.pmTrail = { x: end, y: H - band + y + r };
	}

	// how much of the word and of the line is on the page
	function headed(word, stroke) {
		words.title.forEach((node, i) => letter(node, clamp(word * words.title.length - i, 0, 1)));
		ink(underline, stroke);
	}

	// short, six-sided and orange, tip at 0,0, drawn as loosely as everything else
	const dropped = length => '<svg width="' + 130 * length / 110 + '" height="' + 44 * length / 110 + '" viewBox="-8 -22 130 44"><g stroke="#3a2416" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">' +
		'<path d="M0 0 25 -10.5Q24 0 26 10.5Z" fill="#ecd3ab"/><path d="M0 0 9 -3.8Q10 0 9 3.8Z" fill="#23262b"/>' +
		'<path d="M25 -10.5C52 -11.4 80 -9.8 105 -10.6Q111 0 105 10.6C80 9.6 52 11.5 26 10.5Q29 7 25.5 3.6Q30 0 25.5 -3.6Q29 -7 25 -10.5Z" fill="#FF8A3D"/>' +
		'<path d="M26 -3.6C54 -4.2 82 -3 107 -3.8M26 3.6C50 3 84 4.6 107 3.6" fill="none" stroke-width="1.2" opacity="0.75"/>' +
		'<path d="M29 -7.4 101 -7.1" fill="none" stroke="#ffc394" stroke-width="2.2"/></g></svg>';

	function ground() {
		if (!flight) return;
		flight.node.remove();
		flight = null;
		headed(1, 1);
	}

	function drop(detail) {
		ground();
		if (!ready || !motion() || !detail) return;
		const spot = (kept ? slot : heading).getBoundingClientRect();
		// only onto a heading that is on the screen
		if (!spot.width || spot.bottom < 0 || spot.top > window.innerHeight) return;
		const node = document.createElement('div');
		node.className = 'pm-dropped';
		node.setAttribute('aria-hidden', 'true');
		const length = small() ? 70 : 110;
		node.innerHTML = dropped(length);
		// the tip sits at the node's corner
		node.style.margin = -22 * length / 110 + 'px 0 0 ' + -8 * length / 110 + 'px';
		node.style.transformOrigin = 8 * length / 110 + 'px ' + 22 * length / 110 + 'px';
		document.body.appendChild(node);
		flight = { node, length, from: detail, began: performance.now(), done: null, left: null };
		headed(0, 0);
		// the rest is written again, starting as this pencil gets to work
		radarStep.began = null;
		radarStep.t = 0;
		wake();
	}

	function pose(x, y, turn, opacity, grow) {
		flight.node.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) rotate(' + turn.toFixed(1) + 'deg)' + (grow && grow !== 1 ? ' scale(' + grow.toFixed(3) + ')' : '');
		flight.node.style.opacity = opacity === undefined ? '1' : opacity.toFixed(2);
	}

	function onLine(p) {
		const m = underline.ownerSVGElement.getScreenCTM();
		if (!m) return [0, 0];
		const at = underline.getPointAtLength(underline.getTotalLength() * p);
		return [m.a * at.x + m.c * at.y + m.e, m.b * at.x + m.d * at.y + m.f];
	}

	function onWord(p) {
		const i = Math.min(words.title.length - 1, Math.floor(p * words.title.length));
		const q = p * words.title.length - i;
		const r = words.title[i].getBoundingClientRect();
		return [r.left + r.width * q, r.top + r.height * (0.66 + 0.14 * Math.sin(q * Math.PI * 2))];
	}

	// where it is at this moment; returns whether it still needs frames
	function fly(now) {
		const t = now - flight.began;
		const vh = window.innerHeight;
		// scrolled well on: everything is just there
		if (progress(radarStep) > 0.4 || section.getBoundingClientRect().top > vh * 0.5) return ground(), false;
		const WRITING = -52 * Math.PI / 180;
		const half = flight.length / 2;
		const degrees = turn => turn * 180 / Math.PI;
		if (t < FLY) {
			// the popup’s throw: speeds in px/s, angles in radians, falling at 2.2 screens a second squared
			const d = flight.from;
			const start = onWord(0);
			const to = [start[0] + Math.cos(WRITING) * half, start[1] + Math.sin(WRITING) * half];
			const air = FLY * 0.78;
			const u = clamp(t / air, 0, 1);
			const turn0 = d.angle || 0;
			const turn1 = WRITING + Math.PI * 2 * Math.round((turn0 + (d.spin || 9) * air / 1000 - WRITING) / (Math.PI * 2));
			let centre;
			if (u < 1) {
				const s = u * 0.9;
				const at = time => [d.x + (d.vx || 0) * time, d.y + (d.vy || 0) * time + vh * 1.1 * time * time];
				const here = at(s);
				const miss = at(0.9);
				// steered a little, so that it comes down exactly by the word
				centre = [here[0] + (to[0] - miss[0]) * u * u, here[1] + (to[1] - miss[1]) * u * u];
			} else {
				// one light bounce
				centre = [to[0], to[1] - Math.sin((t - air) / (FLY - air) * Math.PI) * 16];
			}
			const turn = turn0 + (turn1 - turn0) * (1 - (1 - u) * (1 - u));
			// as small as it left the window, full size as it lands
			const grow = d.size > 20 ? d.size / flight.length + (1 - d.size / flight.length) * u : 1;
			pose(centre[0] - Math.cos(turn) * half * grow, centre[1] - Math.sin(turn) * half * grow, degrees(turn), 1, grow);
			return true;
		}
		if (t < FLY + WRITE + LINE) {
			const word = clamp((t - FLY) / WRITE, 0, 1);
			const q = clamp((t - FLY - WRITE) / LINE, 0, 1);
			const stroke = q * q * (3 - 2 * q);
			headed(word, stroke);
			const at = word < 1 ? onWord(word) : onLine(stroke);
			pose(at[0], at[1], degrees(WRITING));
			return true;
		}
		headed(1, 1);
		// it goes on down the gutter to where the trail’s tip is, and leads it a little way
		const foot = onLine(1);
		const u = clamp((t - FLY - WRITE - LINE) / DOWN, 0, 1);
		if (flight.left === null) {
			flight.left = window.scrollY;
			flight.done = now + DOWN;
		}
		const e = u * u * (3 - 2 * u);
		const tip = Math.max(foot[1], vh * 0.68);
		const gone = Math.max(clamp(Math.abs(window.scrollY - flight.left) / (vh * 0.4), 0, 1), clamp((now - flight.done - 1600) / 500, 0, 1));
		if (gone >= 1) return ground(), false;
		pose(foot[0], foot[1] + (tip - foot[1]) * e, degrees(WRITING) - 38 * e, 1 - gone);
		return true;
	}

	// hold the step’s screen and say how much of it `content` leaves for `drawing`
	function fit(step, content, drawing) {
		if (!motion()) return Infinity;
		step.track.classList.add('is-held');
		return step.hold.clientHeight - globalThis.Draft.view().bar - 24 - (kept ? BAND : 0) - (content.offsetHeight - drawing.offsetHeight);
	}

	// one desk from 64rem up, two steps below it
	function arrange() {
		const one = desk.matches;
		const [first, second] = section.querySelectorAll('.pm-desk');
		if (one) {
			first.appendChild(pace.margin);
			first.appendChild(pace.sheet);
		} else {
			second.appendChild(pace.margin);
			second.appendChild(pace.sheet);
		}
		first.classList[one ? 'add' : 'remove']('pm-collage');
		charts.classList[one ? 'add' : 'remove']('pm-one');
		paceStep.off = one;
		return [first, second];
	}

	// with the heading if the sheets can make room for it, a little smaller if need be
	function* buildCharts() {
		keep(motion() && held(radarStep));
		yield* sheets();
		if (kept && !small() && !(held(mileStep) && (paceStep.off || held(paceStep)))) {
			keep(false);
			yield* sheets();
		}
	}

	function* sheets() {
		const [first, second] = arrange();
		const least = kept ? 140 : 170;
		reset(mileStep);
		reset(paceStep);
		for (const c of [mileage, pace]) c.plot.style.height = '';
		if (desk.matches) {
			mileage.plot.style.height = pace.plot.style.height = '170px';
			const spare = fit(mileStep, first, pace.plot);
			const tall = fit(mileStep, mileage.sheet, mileage.plot);
			if (spare < least || tall < least) unhold(mileStep);
			const size = v => (v === Infinity || !held(mileStep) ? 270 : Math.min(v, 360)) + 'px';
			pace.plot.style.height = size(spare);
			mileage.plot.style.height = size(tall - 64);
			mileStep.rub = false;
			const next = yield* buildChart(mileStep, mileage, 0, 'left');
			yield* buildChart(mileStep, pace, next + 0.2, 'up');
		} else {
			for (const [step, c, deskOf, way] of [[mileStep, mileage, first, 'up'], [paceStep, pace, second, 'down']]) {
				const spare = small() ? Infinity : fit(step, deskOf, c.plot);
				if (small()) unhold(step);
				if (spare < least) unhold(step);
				else if (spare < Infinity) c.plot.style.height = Math.min(spare, 360) + 'px';
				step.rub = step === mileStep && !small();
				yield* buildChart(step, c, 0, way);
			}
		}
	}

	// the popup is thrown away to show the first step, which waits pinned underneath it
	function tuck() {
		const behind = motion() && !!plate && plate.classList.contains('oc-live') && held(radarStep);
		section.classList[behind ? 'add' : 'remove']('is-behind');
		section.classList[behind && !root.classList.contains('oc-thrown') ? 'add' : 'remove']('pm-away');
		return behind;
	}

	// ---------- Showing a moment ----------

	function ink(node, p) {
		node.style.visibility = p > 0 ? '' : 'hidden';
		node.style.strokeDasharray = p < 1 ? '1 1' : '';
		node.style.strokeDashoffset = p < 1 ? (1 - p).toFixed(3) : '';
	}

	function letter(node, p) {
		node.style.visibility = p > 0 ? '' : 'hidden';
		node.style.clipPath = p > 0 && p < 1 ? 'inset(-40% ' + ((1 - p) * 100).toFixed(0) + '% -40% -40%)' : '';
	}

	function show(step, t) {
		for (const list of [step.strokes, step.writes]) {
			const apply = list === step.strokes ? ink : letter;
			for (const s of list) {
				let p = clamp((t - s.at) / s.dur, 0, 1);
				// the last mark lands exactly on the end
				if (p > 0.999) p = 1;
				if (p !== s.last) apply(s.node, (s.last = p));
			}
		}
		for (const g of step.groups) {
			const o = g.show(t);
			if (o === g.opacity) continue;
			g.opacity = o;
			g.node.style.display = o ? '' : 'none';
			g.node.style.opacity = o < 1 ? o.toFixed(2) : '';
		}
	}

	// where the pencil touches the page for one mark, within the held screen
	function touch(item, p, home) {
		if (item.svg) {
			const m = item.svg.getScreenCTM();
			if (!m) return null;
			const at = item.node.getPointAtLength(item.node.getTotalLength() * p);
			return [m.a * at.x + m.c * at.y + m.e - home.left, m.b * at.x + m.d * at.y + m.f - home.top];
		}
		const r = item.node.getBoundingClientRect();
		return [r.left + r.width * p - home.left, r.top + r.height * (0.66 + 0.14 * Math.sin(p * Math.PI * 2)) - home.top];
	}

	function place(step, point, turn, reach) {
		step.pencil.style.opacity = point ? '1' : '0';
		if (!point) return;
		step.pencil.style.transform = 'translate(' + point[0].toFixed(1) + 'px,' + point[1].toFixed(1) + 'px) rotate(' + turn + 'deg) translate(' + -reach + 'px,0)';
	}

	function follow(step, t) {
		// one pencil at a time: this one waits while the dropped one writes
		if (!motion() || t <= 0 || t >= step.end || (flight && flight.left === null)) return place(step, null);
		let active = null;
		let before = null;
		let after = null;
		for (const item of step.items) {
			if (item.at > t) {
				after = item;
				break;
			}
			if (t < item.at + item.dur) active = item;
			else if (!before || item.at + item.dur > before.at + before.dur) before = item;
		}
		const home = step.hold.getBoundingClientRect();
		if (active) return place(step, touch(active, (t - active.at) / active.dur, home), -52, 0);
		if (!before || !after) return place(step, null);
		// lifted on its way to the next mark
		const from = touch(before, 1, home);
		const to = touch(after, 0, home);
		if (!from || !to) return place(step, null);
		const q = clamp((t - before.at - before.dur) / Math.max(0.001, after.at - before.at - before.dur), 0, 1);
		place(step, [from[0] + (to[0] - from[0]) * q, from[1] + (to[1] - from[1]) * q - Math.sin(q * Math.PI) * 14], -52, 0);
	}

	// ---------- Rubbing out ----------

	// everything to the left of a ragged front is gone, and the rubber rides on it
	function erase(step, e) {
		if (e === step.erased) return;
		step.erased = e;
		const targets = step.hold.querySelectorAll('[data-ink]');
		if (!e) {
			for (const node of targets) node.style.clipPath = '';
			for (const node of step.hold.querySelectorAll('.pm-smudge')) node.style.opacity = '0';
			return;
		}
		const home = step.hold.getBoundingClientRect();
		const W = step.hold.offsetWidth;
		const H = step.hold.offsetHeight;
		const front = -60 + e * (W + 120);
		for (const node of targets) {
			const r = node.getBoundingClientRect();
			const x = front - (r.left - home.left);
			const points = [];
			for (let y = -40, i = 0; y <= r.height + 64; y += 26, i++) points.push((x + (i % 2 ? 22 : -18)).toFixed(0) + 'px ' + y + 'px');
			points.push('3000px ' + (r.height + 64) + 'px', '3000px -40px');
			node.style.clipPath = 'polygon(' + points.join(',') + ')';
		}
		step.hold.querySelectorAll('.pm-smudge').forEach((node, i) => {
			node.style.opacity = clamp((front - (0.15 + 0.3 * i) * W) / 120, 0, 1).toFixed(2);
		});
		// up and down as it crosses
		const zig = Math.abs((e * 6) % 2 - 1);
		if (e < 1) place(step, [front, H * (0.14 + 0.72 * zig)], 128, 73);
		else place(step, null);
	}

	for (const step of steps) {
		for (let i = 0; i < 3; i++) {
			const smudge = document.createElement('i');
			smudge.className = 'pm-smudge';
			smudge.setAttribute('aria-hidden', 'true');
			smudge.style.left = 12 + 30 * i + '%';
			smudge.style.top = 30 + noise(i + 3) * 40 + '%';
			step.hold.appendChild(smudge);
		}
	}

	// ---------- Timing ----------

	let frame = 0;
	const wake = () => {
		if (!frame) frame = requestAnimationFrame(tick);
	};

	// how far through its hold a step is
	function progress(step) {
		if (!held(step)) return 0;
		const rect = step.track.getBoundingClientRect();
		return clamp(-rect.top / Math.max(1, rect.height - step.hold.offsetHeight), 0, 1);
	}

	// where each step has got to. It only goes forward while the section is on screen.
	function advance(step, now, screen, vh, behind) {
		if (!motion()) return (step.t = Infinity);
		// the reader is above the section, or the popup still covers it: ready to be drawn again
		if (behind ? !root.classList.contains('oc-thrown') : screen.top >= vh) {
			step.began = null;
			return (step.t = 0);
		}
		const rect = step.track.getBoundingClientRect();
		// the dropped pencil is still in the air
		if (flight && step === radarStep && now - flight.began < FLY && progress(step) < 0.4) return (step.t = 0);
		// gone past, or come back from below: finished
		if (screen.bottom <= 0 || rect.bottom <= 0) return (step.t = step.end);
		if (step.began === null) {
			const due = behind && step === radarStep ? true : rect.top <= vh * (held(step) ? 0.25 : small() ? 0.7 : 0.5);
			if (step.t >= step.end || !due) return step.t;
			step.began = now - step.t * 1000;
		}
		let t = Math.max(step.t, (now - step.began) / 1000);
		if (held(step)) {
			// all written well before the hold ends: 64% if it is then rubbed out, else 80%
			const scrolled = clamp(progress(step) / (step.rub ? 0.64 : 0.8), 0, 1) * step.end;
			if (scrolled > t) {
				t = scrolled;
				// and it carries on from there when the reader stops
				step.began = now - t * 1000;
			}
		}
		return (step.t = Math.min(t, step.end));
	}

	function tick() {
		frame = 0;
		if (!ready) return;
		const behind = tuck();
		const now = performance.now();
		const screen = section.getBoundingClientRect();
		let again = false;
		glide();
		curl();
		if (flight && fly(now)) again = true;
		else if (!flight) headed(1, 1);
		for (const step of steps) {
			if (step.off) continue;
			const t = advance(step, now, screen, window.innerHeight, behind);
			const e = motion() && step.rub && t >= step.end ? clamp((progress(step) - 0.86) / 0.14, 0, 1) : 0;
			const moved = t !== step.shown;
			if (moved) show(step, (step.shown = t));
			if (e) erase(step, e);
			else {
				erase(step, 0);
				follow(step, t);
			}
			if (motion() && (step.began !== null || flight) && t < step.end) again = true;
		}
		const inked = !section.classList.contains('pm-away') && underline.style.visibility !== 'hidden' &&
			!underline.style.strokeDasharray && (kept || !radarStep.erased);
		section.classList[inked ? 'add' : 'remove']('pm-inked');
		if (again) wake();
	}

	// Built in slices of a few milliseconds, in the browser’s spare time, so no frame is
	// held up. Nothing is shown from it until the whole is ready.
	const later = window.requestIdleCallback ? fn => window.requestIdleCallback(fn, { timeout: 80 }) : fn => setTimeout(fn, 16);
	let ready = false;
	let job = 0;

	function* build() {
		keep(false);
		yield* buildRadar();
		yield;
		yield* buildCharts();
		for (const step of steps) {
			step.items = step.strokes.concat(step.writes).sort((a, b) => a.at - b.at);
			step.end = step.items.reduce((max, i) => Math.max(max, i.at + i.dur), 0);
			step.erased = null;
			yield;
			// every mark unmade, ready for the pencil
			show(step, (step.shown = motion() ? 0 : Infinity));
		}
	}

	function drawAll() {
		if (!pen) return;
		ground();
		ready = false;
		const mine = ++job;
		const work = build();
		const slice = () => {
			// a newer size has taken over
			if (mine !== job) return;
			const until = performance.now() + 5;
			let piece;
			do piece = work.next();
			while (!piece.done && performance.now() < until);
			if (!piece.done) return later(slice);
			curled = '';
			ready = true;
			tick();
		};
		later(slice);
	}

	// ---------- Events ----------

	if (motion()) {
		// held from the start, so the page below does not move later
		arrange();
		steps.forEach(step => step === radarStep || !small() ? step.track.classList.add('is-held') : unhold(step));
		tuck();
	}

	let loading = false;
	function load() {
		if (loading) return;
		loading = true;
		const faces = ['500 24px Caveat', '700 28px Caveat', '400 13px "Fuzzy Bubbles"', '700 16px "Fuzzy Bubbles"'];
		const fonts = Promise.all(faces.map(f => document.fonts.load(f))).catch(() => {});
		const library = loadRough().then(m => (m.default || m).generator()).catch(error => {
			console.error(error);
			return plainPen();
		});
		Promise.all([library, fonts]).then(([made]) => {
			pen = made;
			drawAll();
		});
	}

	// started while the coding page is on screen, well before the popup is thrown
	const near = new IntersectionObserver((entries, self) => {
		if (!entries.some(e => e.isIntersecting)) return;
		self.disconnect();
		load();
	}, { rootMargin: '900px 0px' });
	near.observe(section);
	const coding = document.querySelector('.code-run');
	if (coding) near.observe(coding);

	addEventListener('scroll', () => {
		const r = section.getBoundingClientRect();
		// one screen either side is enough to finish or reset
		if (r.bottom < -window.innerHeight || r.top > window.innerHeight * 2) {
			for (const step of steps) if (pen && !step.off && step.t !== (r.top > 0 ? 0 : step.end)) return wake();
			return;
		}
		wake();
	}, { passive: true });

	function thrown() {
		load();
		tuck();
		wake();
	}
	document.addEventListener('onecraft:thrown', thrown);
	document.addEventListener('onecraft:pencil', event => {
		tuck();
		drop(event.detail);
	});
	document.addEventListener('onecraft:back', () => {
		ground();
		section.classList.remove('pm-inked');
		for (const step of steps) {
			step.began = null;
			step.t = 0;
		}
		tuck();
		wake();
	});
	if (root.classList.contains('oc-thrown')) thrown();

	still.addEventListener('change', () => {
		tuck();
		drawAll();
	});

	let size = '';
	let pending = 0;
	const measure = () => section.clientWidth + 'x' + globalThis.Draft.view().tall + (plate && plate.classList.contains('oc-live') ? 'l' : '');
	function resized() {
		const next = measure();
		if (next === size) return;
		size = next;
		cancelAnimationFrame(pending);
		pending = requestAnimationFrame(drawAll);
	}
	size = measure();
	addEventListener('resize', resized);
	new ResizeObserver(resized).observe(section);
	if (plate) new MutationObserver(resized).observe(plate, { attributes: true, attributeFilter: ['class'] });
})();
