// Education moment: a chalk bulb throws out sketched ideas, which regroup into the EdTech Knowledge Canvas.
(() => {
	'use strict';
	const root = document.documentElement;
	const section = document.querySelector('.education');
	const track = section && section.querySelector('.chalk-track');
	if (!track || !root.classList.contains('is-scrub')) return;

	const stage = track.querySelector('.chalk-stage');
	const inner = track.querySelector('.chalk-inner');
	const say = track.querySelector('.chalk-say');
	const sayA = say.querySelector('.say-a');
	const sayB = say.querySelector('.say-b');
	const board = track.querySelector('.board');
	const head = track.querySelector('.chalk-head');
	const before = section.querySelector('.chalk-before');
	const foot = track.querySelector('.chalk-foot');
	const returnBox = board.querySelector('.board-return');
	const returnLine = board.querySelector('.return-line');
	const returnHead = board.querySelector('.return-head');
	const nexts = [...board.querySelectorAll('.arrow-next')];
	const columns = [...board.querySelectorAll('.board-column')];
	const headings = columns.map(c => c.querySelector('.board-stage'));
	const NS = 'http://www.w3.org/2000/svg';
	const TINTS = ['#BCD2F5', '#B5E0D5', '#EDD9B2', '#D6CBF3'];

	const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
	const ramp = (v, a, b) => clamp((v - a) / (b - a), 0, 1);
	const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
	const seeded = seed => () => {
		seed = seed + 0x6D2B79F5 | 0;
		let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
		t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
		return ((t ^ t >>> 14) >>> 0) / 4294967296;
	};
	function svg(name, attrs, parent) {
		const node = document.createElementNS(NS, name);
		for (const key in attrs) node.setAttribute(key, attrs[key]);
		parent.appendChild(node);
		return node;
	}
	function make(tag, cls, parent, text) {
		const node = document.createElement(tag);
		node.className = cls;
		if (text !== undefined) node.textContent = text;
		parent.appendChild(node);
		return node;
	}

	// ---------- Built once ----------

	const dust = make('canvas', 'chalk-dust', stage);
	const ctx = dust.getContext('2d');
	const layer = make('div', 'chalk-layer', stage);
	dust.setAttribute('aria-hidden', 'true');
	layer.setAttribute('aria-hidden', 'true');

	// one hand-sketched object per term, drawn in a 48 by 48 box
	const DOODLES = {
		'Learning objectives': ['M23 9C12 8 5 16 5 26C5 36 13 43 23 43C33 43 41 36 40 26', 'M23 17C17 16 13 20 13 26C13 31 17 35 23 35C28 35 32 31 32 26', 'M22 26L23 26.5', 'M23 26L42 7', 'M35 6L36 13L43 13'],
		'Assessment planning': ['M7 11L41 10L42 42L6 41Z', 'M7 19L41 18', 'M15 6L15 14', 'M33 6L33 14', 'M13 26L18 26M22 26L27 26M31 26L36 26', 'M13 34L18 34M22 33L27 34', 'M30 34L33 37L38 31'],
		'Product discovery': ['M21 6C12 6 6 12 6 21C6 30 13 35 21 35C30 35 36 29 36 20C36 12 30 7 22 6', 'M31 31L43 43', 'M13 18C14 14 17 12 21 12'],
		'Accessible materials': ['M24 22C18 17 11 17 5 19L5 41C12 39 18 40 24 44C30 40 36 39 43 41L43 19C37 17 30 17 24 22L24 43', 'M14 10C18 4 30 3 35 10C29 16 20 17 14 10Z', 'M24 9C23 9 23 11 25 11C26 10 25 8 24 9'],
		'Worksheet design': ['M10 5L30 5L38 13L38 27', 'M30 5L30 13L38 13', 'M10 5L9 43L26 43', 'M15 16L24 16M15 23L31 22M15 30L26 30', 'M29 42L30 36L41 25L46 30L35 41L29 42'],
		'Scaffolding': ['M14 44L18 5', 'M34 44L31 5', 'M17 12L32 13', 'M17 21L32 20', 'M16 29L33 29', 'M15 37L34 38'],
		'Formative assessment': ['M9 40L11 31L31 8L39 15L18 38L9 40', 'M27 13L35 19', 'M11 31L18 38', 'M27 36L32 42L44 28'],
		'Platform onboarding': ['M18 6L39 6L39 43L18 43', 'M18 6L30 12L30 47L18 43L18 6', 'M26 27L26.5 29', 'M3 25L15 25', 'M10 20L15 25L10 30'],
		'Tutoring': ['M12 9C7 9 4 13 4 17C4 22 8 25 12 25C17 25 20 21 20 17C20 12 17 9 12 9', 'M4 42C4 33 8 30 12 30C17 30 21 34 21 42', 'M36 9C31 9 28 13 28 17C28 22 31 25 36 25C41 25 44 21 44 17C44 12 40 9 36 9', 'M27 42C27 33 32 30 36 30C41 30 44 34 44 42', 'M22 14L26 14M22 20L26 20'],
		'Game-based learning': ['M14 13C8 13 5 20 4 29C3 38 7 40 11 37L17 31L31 31L37 37C41 40 45 38 44 29C43 20 40 13 34 13C29 13 28 15 24 15C20 15 19 13 14 13', 'M12 22L20 22M16 18L16 26', 'M31 20L31.5 21M36 24L36.5 25'],
		'Rubric design': ['M5 8L43 7L44 41L4 42Z', 'M5 19L43 19M5 30L43 30', 'M18 8L18 41M31 8L31 41', 'M8 13L11 16L15 11', 'M21 24L24 27L28 21', 'M34 35L37 38L41 33'],
		'Rubric scoring': ['M12 12L15 19L22 19L16 24L19 32L12 27L5 32L8 24L2 19L9 19Z', 'M36 12L39 19L46 19L40 24L43 32L36 27L29 32L32 24L26 19L33 19Z', 'M24 25L27 32L34 32L28 37L31 45L24 40L17 45L20 37L14 32L21 32Z'],
		'Learning analytics': ['M6 6L6 42L44 42', 'M11 42L11 32L17 32L17 42', 'M22 42L22 23L28 23L28 42', 'M33 42L33 12L39 13L39 42', 'M10 23L21 15L25 17L33 6'],
		'Quiz review': ['M24 4C12 4 4 12 4 24C4 36 13 44 24 44C36 44 44 35 44 24C44 13 36 5 25 4', 'M17 18C17 13 21 11 25 11C29 11 32 14 31 18C30 23 24 23 24 29', 'M24 35L24.5 36.5'],
		'Actionable feedback': ['M8 8L40 7C43 7 45 10 45 13L44 28C44 31 42 33 39 33L23 33L12 43L14 33L8 33C5 33 4 31 4 28L4 13C4 10 5 8 8 8', 'M15 20L21 26L33 14'],
		'Reteaching': ['M16 6L44 6L44 28L16 28Z', 'M22 13L36 13M22 20L31 20', 'M30 28L30 34', 'M34 42C24 47 8 44 8 30L8 19', 'M3 25L8 18L14 24'],
		'Product iteration': ['M9 21C10 12 18 7 27 8C33 9 37 12 39 17', 'M40 8L39 18L30 16', 'M39 27C38 36 30 41 21 40C15 39 11 36 9 31', 'M8 40L9 30L18 32'],
		'Revision tracking': ['M10 16C13 9 19 5 26 5C36 5 43 13 43 23C43 33 35 41 25 41C15 41 8 34 7 25', 'M7 8L9 18L18 15', 'M25 13L25 24L33 28'],
	};
	// thought clouds on six ideas, three in each word size
	const CLOUDS = new Set(['Learning objectives', 'Formative assessment', 'Actionable feedback', 'Product discovery', 'Rubric design', 'Game-based learning']);
	const BIG = new Set(['Learning objectives', 'Formative assessment', 'Actionable feedback', 'Scaffolding', 'Rubric scoring', 'Tutoring', 'Learning analytics']);
	const LAYOUTS = ['left', 'above', 'right', 'left', 'above', 'above', 'left', 'right', 'above', 'right', 'right', 'above', 'left', 'above', 'left', 'above', 'right', 'left'];
	// one stroke of coloured chalk on some of the white doodles
	const ACCENTS = {
		'Learning objectives': ['#FFB27A', 4], 'Formative assessment': ['#9FE3B0', 3], 'Actionable feedback': ['#9FE3B0', 1],
		'Rubric design': ['#9FE3B0', 4], 'Rubric scoring': ['#FFE08A', 0], 'Learning analytics': ['#FFB27A', 4],
		'Platform onboarding': ['#FFE08A', 3],
	};
	// redraw a clean outline as a hand would: one stroke at a time, overshooting, some gone over twice
	function chalk(lines, rand) {
		const j = n => (rand() - 0.5) * n;
		const out = [];
		for (const line of lines) {
			const tokens = line.match(/[MLCZ]|-?[\d.]+/g);
			let at = [0, 0], start = [0, 0], command = '', i = 0, curve = '';
			const num = () => +tokens[i++];
			const flush = () => { if (curve) out.push(curve); curve = ''; };
			const straight = (a, b) => {
				flush();
				const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
				const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
				// one pass from corner to corner, with a slight hand wobble
				const bow = j(Math.min(1.6, len / 10));
				out.push('M' + (a[0] + j(0.4)).toFixed(1) + ' ' + (a[1] + j(0.4)).toFixed(1) +
					'Q' + ((a[0] + b[0]) / 2 - uy * bow).toFixed(1) + ' ' + ((a[1] + b[1]) / 2 + ux * bow).toFixed(1) +
					' ' + (b[0] + j(0.4)).toFixed(1) + ' ' + (b[1] + j(0.4)).toFixed(1));
			};
			while (i < tokens.length) {
				if (/[MLCZ]/.test(tokens[i])) command = tokens[i++];
				if (command === 'Z') { straight(at, start); at = start; command = ''; continue; }
				if (command === 'M') { flush(); at = start = [num(), num()]; command = 'L'; continue; }
				if (command === 'L') { const to = [num(), num()]; straight(at, to); at = to; continue; }
				const c = [num() + j(0.8), num() + j(0.8), num() + j(0.8), num() + j(0.8), num() + j(0.4), num() + j(0.4)];
				if (!curve) curve = 'M' + (at[0] + j(0.5)).toFixed(1) + ' ' + (at[1] + j(0.5)).toFixed(1);
				curve += 'C' + c.map(v => v.toFixed(1)).join(' ');
				at = [c[4], c[5]];
			}
			flush();
		}
		return out;
	}
	const notes = [];
	columns.forEach((column, col) => {
		for (const card of column.querySelectorAll('.board-card')) {
			const i = notes.length;
			const name = card.textContent.trim();
			const art = make('div', 'chalk-art', layer);
			const frame = svg('svg', { class: 'chalk-holder', focusable: 'false' }, art);
			const frameLine = svg('path', { pathLength: 1 }, frame);
			const doodle = { node: svg('svg', { class: 'chalk-doodle', viewBox: '0 0 48 48', focusable: 'false' }, art), paths: [] };
			const ink = () => {
				const hand = seeded(300 + i);
				const [accent, picked] = ACCENTS[name] || [];
				(DOODLES[name] || []).forEach((line, k) => {
					for (const d of chalk([line], hand)) {
						const path = svg('path', { d, pathLength: 1, 'stroke-width': (2.1 + hand() * 0.5).toFixed(2), 'stroke-opacity': 0.95 }, doodle.node);
						if (k === picked && i % 3 !== 1) path.setAttribute('stroke', accent);
						doodle.paths.push(path);
					}
				});
			};
			const el = make('span', 'chalk-note', layer, name);
			// white for most, a chalk tint for every third
			if (i % 3 === 1) art.style.color = el.style.color = TINTS[(i - 1) / 3 % 3];
			// the word gets its own box, so a note can land exactly on it
			card.textContent = '';
			const word = make('span', '', card, name);
			const ring = svg('svg', { class: 'card-ring', focusable: 'false' }, card);
			const rect = svg('rect', { x: 0.5, y: 0.5, rx: 8, pathLength: 1 }, ring);
			const index = i;
			notes.push({ index, name, ink, card, word, el, col, art, frame, frameLine, doodle, ring, rect, cloud: CLOUDS.has(name), big: BIG.has(name), layout: LAYOUTS[i] });
		}
	});

	// the light bulb the ideas come out of
	const bulb = make('div', 'chalk-bulb', layer);
	const bulbArt = svg('svg', { viewBox: '0 0 100 120', focusable: 'false' }, bulb);
	const bulbFill = svg('path', { class: 'bulb-fill', d: 'M50 24C33 24 22 36 22 51C22 62 29 68 34 75C37 79 38 83 38 87L62 87C62 83 63 79 66 75C71 68 78 62 78 51C78 36 67 24 50 24Z' }, bulbArt);
	const bulbLines = [
		'M50 24C33 24 22 36 22 51C22 62 29 68 34 75C37 79 38 83 38 87L62 87C62 83 63 79 66 75C71 68 78 62 78 51C78 36 67 23 49 24',
		'M39 93L61 92M40 99L60 98M44 105C47 109 53 109 56 104',
		'M42 87L43 62L47 68L50 61L54 68L57 62L58 87',
		'M31 49C31 41 37 34 44 33'
	].map(d => svg('path', { d, pathLength: 1 }, bulbArt));
	// inside the warm glass the filament reads dark, the shine white
	bulbLines[2].setAttribute('stroke', '#A86E14');
	bulbLines[3].setAttribute('stroke', '#FFFFFF');
	const rays = ['M50 2L50 13', 'M19 13L27 22', 'M81 12L73 22', 'M3 47L14 49', 'M97 47L86 49', 'M10 76L20 71', 'M90 76L80 71']
		.map(d => svg('path', { class: 'ray', d, pathLength: 1 }, bulbArt));

	const raysGroup = svg('g', {}, bulbArt);
	for (const ray of rays) raysGroup.appendChild(ray);
	// the spark the bulb's light gathers into, with a short glow behind it
	const embers = [0, 1, 2, 3, 4, 5].map(() => {
		const ember = make('i', 'chalk-ember', layer);
		ember.style.opacity = 0;
		return ember;
	});

	// take-off order: a fixed shuffle, so the flock comes from all over
	const shuffle = seeded(7);
	const order = notes.map((_, i) => i);
	for (let i = order.length - 1; i > 0; i--) {
		const j = Math.floor(shuffle() * (i + 1));
		[order[i], order[j]] = [order[j], order[i]];
	}
	const FLIGHT = 0.08;
	order.forEach((n, k) => { notes[n].start = 0.36 + (k / (order.length - 1)) * 0.11; });
	for (const n of notes) {
		const r = seeded(100 + notes.indexOf(n));
		n.bend = (r() < 0.5 ? -1 : 1) * (0.18 + r() * 0.2);
		n.puff = Array.from({ length: 10 }, () => [r() * Math.PI * 2, 0.35 + r() * 0.65, 0.8 + r() * 1.8]);
	}
	const columnStart = columns.map((_, col) => Math.min(...notes.filter(n => n.col === col).map(n => n.start)) + FLIGHT * 0.55);

	// ---------- Layout ----------

	let W = 0, H = 0, pinned = false, specks = [], returnArrow = false, queued = false, dead = false;

	function fits() {
		const pad = getComputedStyle(inner);
		let need = parseFloat(pad.paddingTop) + parseFloat(pad.paddingBottom) + 8;
		for (const node of inner.children) need += node.offsetHeight;
		return need <= H - globalThis.Draft.view().bar;
	}

	// hand the board back to the stylesheet: the static, finished canvas
	function unstyle() {
		for (const node of [sayA, sayB, board, foot, ...columns, ...headings, ...notes.map(n => n.card), ...notes.map(n => n.rect), ...nexts, returnLine, returnHead, returnLine.querySelector('path')]) node.style.cssText = '';
	}

	function layout() {
		if (dead) return;
		job = null;
		ready = false;
		measured.clear();
		section.classList.add('is-chalk');
		section.classList.remove('is-tight');
		W = stage.clientWidth;
		H = stage.clientHeight;
		if (!W || !H) return;
		pinned = false;
		for (const [out, tight] of [[false, false], [false, true], [true, false], [true, true]]) {
			placeHead(out);
			section.classList.toggle('is-tight', tight);
			H = stage.clientHeight;
			if ((pinned = fits())) break;
		}
		if (!pinned) {
			// a window too small for all 18 cards: no pin, just the board
			section.classList.remove('is-chalk', 'is-tight');
			placeHead(false);
			unstyle();
			for (const name of ['--bulb-x', '--bulb-y', '--bulb-on', '--bulb-rubbed', '--spark-x', '--spark-y', '--spark', '--written']) stage.style.removeProperty(name);
			stage.chalkLane = stage.chalkBoxes = stage.chalkSay = undefined;
			dust.width = dust.height = 0;
			return;
		}
		job = prepare();
		pump();
		render();
	}

	// ---------- Preparation, in slices ----------

	const measured = new Map();
	let job = null, ready = false, wanted = false, waiting = false;

	function* prepare() {
		for (const n of notes) {
			if (n.doodle.paths.length) continue;
			n.ink();
			yield;
		}
		measureSentence();
		measureTargets();
		yield;
		yield* arrange();
		specks = [];
		const r = seeded(W + H);
		for (let i = 0; i < 140; i++) specks.push([r() * W, r() * H, 0.4 + r() * 1.1, 0.05 + r() * 0.12]);
		ready = true;
		queue();
	}

	// about 5 ms of work at a time, while the browser has nothing better to do
	function pump() {
		if (!wanted || !job || waiting) return;
		waiting = true;
		const slice = () => {
			waiting = false;
			const end = performance.now() + 5;
			while (job && performance.now() < end) if (job.next().done) job = null;
			pump();
		};
		if (window.requestIdleCallback) requestIdleCallback(slice, { timeout: 200 });
		else setTimeout(slice, 16);
	}

	// the visitor is already here: do the rest now
	function finish() {
		while (job && !job.next().done);
		job = null;
	}

	function placeHead(out) {
		section.classList.toggle('head-out', out);
		if (out) {
			if (head.parentNode !== before) before.appendChild(head);
		} else if (head.parentNode !== inner) {
			inner.insertBefore(head, say);
		}
	}

	// the first half starts centred and makes room as the second is written
	let shift = 0, ink = null;
	function measureSentence() {
		sayA.style.transform = '';
		const base = stage.getBoundingClientRect();
		const line = say.getBoundingClientRect();
		const a = sayA.getBoundingClientRect();
		const b = sayB.getBoundingClientRect();
		// wrapped: each half is already centred on its own line
		const oneLine = b.left >= a.right - 1;
		shift = oneLine ? line.left + line.width / 2 - (a.left + a.width / 2) : 0;
		ink = { left: b.left - base.left, right: b.right - base.left, base: b.top - base.top + b.height * 0.72 };
		// the finished sentence, for the trail that underlines it
		stage.chalkSay = { x: (oneLine ? a.left : b.left) - base.left, r: ink.right, y: b.bottom - base.top + 1 };
	}

	// the light gathers at the bulb's base, travels to the sentence, then writes it
	function spark(raw) {
		const travel = ease(ramp(raw, 0.29, 0.35));
		const written = ramp(raw, 0.35, 0.52);
		const from = { x: core.x, y: core.y + core.size * 0.49 };
		const to = { x: ink.left, y: ink.base };
		const c1 = { x: clamp(from.x - Math.min(240, W * 0.2), 8, W - 8), y: from.y - 30 };
		const c2 = { x: clamp(to.x - Math.min(110, W * 0.12), 8, W - 8), y: to.y + (from.y - to.y) * 0.45 };
		const at = t => {
			const u = 1 - t;
			return {
				x: u * u * u * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * to.x,
				y: u * u * u * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * to.y,
			};
		};
		let point = at(travel);
		if (written > 0) {
			// it bobs like a pen and comes to rest on the full stop
			const pen = Math.sin(written * 60) * 5 * Math.min(1, (1 - written) * 6);
			point = { x: ink.left + (ink.right - ink.left) * written, y: ink.base + pen };
		}
		return { travel, written, point, at };
	}

	function measureTargets() {
		const base = stage.getBoundingClientRect();
		for (const n of notes) {
			const box = n.card.getBoundingClientRect();
			const text = n.word.getBoundingClientRect();
			n.textW = text.width;
			n.tx = text.left - base.left + text.width / 2;
			n.ty = box.top - base.top + box.height / 2;
			n.tw = box.width;
			n.th = box.height;
			n.font = parseFloat(getComputedStyle(n.card).fontSize);
			{
				n.ring.setAttribute('width', box.width);
				n.ring.setAttribute('height', box.height);
				n.rect.setAttribute('width', Math.max(0, box.width - 1));
				n.rect.setAttribute('height', Math.max(0, box.height - 1));
			}
		}
		// drawn in real pixels, so a dash offset can trace it
		const w = returnBox.offsetWidth, h = returnBox.offsetHeight;
		returnArrow = w > 0 && h > 0;
		if (returnArrow) {
			returnLine.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
			const path = returnLine.querySelector('path');
			path.setAttribute('d', 'M' + w + ' 0V' + (h - 1) + 'H0V2');
			path.setAttribute('pathLength', '1');
		}
	}

	// a thought cloud round a w by h block, drawn about its own centre, and the room it takes
	function cloudShape(w, h, pad, rand) {
		const j = n => (rand() - 0.5) * n;
		const f = v => v.toFixed(1);
		const b = (h / 2 + pad) * 1.3, a = Math.max((w / 2 + pad) * 1.22, b * 1.4), n = 10 + Math.floor(rand() * 2);
		const points = [];
		for (let i = 0; i < n; i++) {
			const t = (i + j(0.45)) / n * Math.PI * 2 + 0.2;
			points.push([Math.cos(t) * a, Math.sin(t) * b]);
		}
		let d = 'M' + f(points[0][0]) + ' ' + f(points[0][1]);
		for (let i = 1; i <= n; i++) {
			const [x, y] = points[i % n], [px, py] = points[i - 1];
			const r = Math.hypot(x - px, y - py) * (0.55 + rand() * 0.12);
			d += 'A' + f(r) + ' ' + f(r) + ' 0 0 1 ' + f(x) + ' ' + f(y);
		}
		return { d, a, b, w: a * 2.2, h: b * 2.28 };
	}

	const core = { x: 0, y: 0, size: 0 };
	const overlap = (a, b, gap) => (a.w + b.w) / 2 + gap > Math.abs(a.x - b.x) && (a.h + b.h) / 2 + gap > Math.abs(a.y - b.y);

	// set one idea's word at its size and work out where its parts sit
	function build(n, least, small) {
		const size = n.big ? Math.round(least * 1.35) : least;
		// two lines are broken by hand, so the block is only as wide as its longer line
		const space = n.name.indexOf(' ');
		const two = space > 0 && (small || n.cloud || n.index % 2 === 0);
		const text = two ? n.name.slice(0, space) + '\n' + n.name.slice(space + 1) : n.name;
		if (n.el.textContent !== text) n.el.textContent = text;
		n.el.style.fontSize = size + 'px';
		const key = n.index + ' ' + size + ' ' + two;
		let box = measured.get(key);
		if (!box) measured.set(key, box = [n.el.offsetWidth, n.el.offsetHeight]);
		[n.w, n.h] = box;
		n.size = size;
		let layout = n.layout;
		if (small && n.w + size * 2 > W * 0.42) layout = 'above';
		n.d = Math.round(size * (small ? 1.6 : 1.75));
		n.wx = n.wy = n.dx = n.dy = 0;
		// a doodle keeps a margin inside its own box, so 5 here reads as 9
		const gap = 5;
		if (layout === 'above') {
			n.cw = Math.max(n.w, n.d);
			n.ch = n.d + n.h + 2;
			n.dy = -(n.ch - n.d) / 2;
			n.wy = (n.ch - n.h) / 2;
		} else {
			const side = layout === 'left' ? -1 : 1;
			n.cw = n.w + n.d + gap;
			n.ch = Math.max(n.d, n.h);
			n.dx = side * (n.cw - n.d) / 2;
			n.wx = -side * (n.cw - n.w) / 2;
		}
		n.boxW = n.cw;
		n.boxH = n.ch;
		n.shape = '';
	}

	// yields as it goes so the search can be spread over idle time
	function* arrange() {
		const small = W < 640;
		const top = say.getBoundingClientRect().bottom - stage.getBoundingClientRect().top + 16;
		const areaH = H - globalThis.Draft.view().bar - top - 8;
		// clear space between ideas, and from the screen's edges
		const apart = small ? 12 : 24, edge = small ? 12 : 32;
		core.size = small ? clamp(areaH * 0.16, 64, 96) : clamp(areaH * 0.24, 96, 180);
		core.x = W * (small ? 0.52 : 0.525);
		core.y = top + areaH * 0.46;
		const base = core.y + core.size * 0.49;
		// the bulb with its rays, and the room round them
		const air = small ? 14 : 24;
		const bulbBox = { x: core.x, y: core.y - core.size * 0.045, w: core.size * 0.94 + air * 2, h: core.size * 1.07 + air * 2 };
		// the trail's way in: along from the left gutter, then up into the bulb's base
		const gutter = small ? 10 : 16, run = base + 30;
		const lane = [[gutter, run], [core.x, run], [core.x, base]];
		const laneBoxes = [
			{ x: (gutter + core.x) / 2, y: run, w: core.x - gutter + 40, h: 40 },
			{ x: core.x, y: (base + run) / 2, w: 40, h: run - base },
		];
		bulb.style.width = core.size + 'px';
		bulb.style.height = core.size * 1.2 + 'px';

		const scale = clamp(Math.min(W / 1440, areaH / 640), 0.8, 1.2);
		const pops = [...order].reverse();
		// on phones a dozen ideas are plenty; the rest join as their cards form
		const wanted_ = small ? pops.slice(0, 12) : pops;
		let chosen = null, clouds = [];
		for (let attempt = 0, shrink = 1; attempt < 9; attempt++, shrink *= 0.95) {
			const rand = seeded(W * 3 + H + attempt * 17);
			const least = small ? 17 : Math.max(20, Math.round(23 * scale * shrink));
			for (const n of notes) build(n, least, small);
			yield;
			// two cloud sizes: each fits the largest block of its word size
			const shapes = [false, true].map(big => {
				const set = notes.filter(n => n.cloud && n.big === big);
				const shape = cloudShape(Math.max(...set.map(n => n.cw)), Math.max(...set.map(n => n.ch)), small ? 4 : 10, seeded(big ? 41 : 43));
				return shape;
			});
			for (const n of notes) {
				const shape = shapes[n.big ? 1 : 0];
				// too wide for the screen: the words go without a cloud
				if (!n.cloud || shape.w > W * (small ? 0.6 : W < 1024 ? 0.42 : 0.3) || shape.h > areaH * 0.4) continue;
				n.shape = shape.d;
				n.a = shape.a;
				n.b = shape.b;
				n.boxW = shape.w;
				n.boxH = shape.h;
			}
			// largest first, each where it has the most room
			const queue_ = wanted_.map(i => notes[i]).sort((a, b) => b.boxW * b.boxH - a.boxW * a.boxH);
			const spots = [];
			const sides = [0, 0, 0, 0];
			for (const n of queue_) {
				const hw = n.boxW / 2, hh = n.boxH / 2;
				const spanX = W - edge * 2 - n.boxW, spanY = H - globalThis.Draft.view().bar - top - edge - n.boxH;
				if (spanX < 0 || spanY < 0) continue;
				let best = null;
				for (let t = 0; t < 500; t++) {
					if (t % 100 === 99) yield;
					const box = { x: edge + hw + rand() * spanX, y: top + hh + rand() * spanY, w: n.boxW, h: n.boxH };
					if (overlap(box, bulbBox, 0) || laneBoxes.some(o => overlap(box, o, 0))) continue;
					let nearest = 140, lined = 0, clear = true;
					for (const [, o] of spots) {
						if (overlap(box, o, apart)) { clear = false; break; }
						const gx = Math.abs(box.x - o.x) - (box.w + o.w) / 2, gy = Math.abs(box.y - o.y) - (box.h + o.h) / 2;
						nearest = Math.min(nearest, Math.hypot(Math.max(0, gx), Math.max(0, gy)));
						// no rows and no columns
						if (Math.abs(box.y - o.y) < 18) lined++;
						if (Math.abs(box.x - o.x) < 22) lined++;
					}
					if (!clear) continue;
					const side = Math.abs(box.x - core.x) / W > Math.abs(box.y - core.y) / areaH ? (box.x < core.x ? 0 : 1) : (box.y < core.y ? 2 : 3);
					const far = Math.hypot(box.x - core.x, (box.y - core.y) * W / areaH * 0.6);
					// bigger words sit nearer the bulb, and every side gets its share
					const score = nearest - lined * 45 - sides[side] * 22 - far * (n.big || n.cloud ? 0.22 : 0.04);
					if (!best || score > best.score) best = { box, score, side };
				}
				if (!best) continue;
				sides[best.side]++;
				spots.push([n, best.box]);
			}
			if (!chosen || spots.length > chosen.spots.length) chosen = { spots, least, shapes };
			if (spots.length === wanted_.length) break;
		}
		// later tries re-measured the ideas: set the winning ones back
		for (const n of notes) build(n, chosen.least, small);
		for (const [n, box] of chosen.spots) {
			n.cx = box.x;
			n.cy = box.y;
			const shape = chosen.shapes[n.big ? 1 : 0];
			if (n.cloud && Math.abs(box.w - shape.w) < 1) {
				n.shape = shape.d;
				n.a = shape.a;
				n.b = shape.b;
				n.boxW = shape.w;
				n.boxH = shape.h;
			}
		}
		yield;
		const boxes = chosen.spots.map(spot => spot[1]);
		const shown = pops.filter(i => chosen.spots.some(([n]) => n.index === i));

		const shownCount = shown.length;
		// hop round the burst so neighbours do not pop one after the other
		const gcd = (x, y) => y ? gcd(y, x % y) : x;
		let hop = 7;
		while (gcd(hop, shownCount) !== 1) hop++;
		const rand = seeded(W + H * 3);
		// boxes and the clear lane the trail's cable follows
		stage.chalkBoxes = boxes;
		stage.chalkLane = lane;
		publish(spark(-1));
		stage.style.setProperty('--bulb-x', core.x.toFixed(1) + 'px');
		stage.style.setProperty('--bulb-y', base.toFixed(1) + 'px');
		for (const [index, n] of notes.entries()) {
			const at = shown.indexOf(index);
			n.dropped = at < 0;
			n.art.style.display = n.dropped ? 'none' : '';
			n.a0 = (rand() * 2 - 1) * 3;
			n.phase = rand() * 6.28;
			n.drawn = -1;
			n.pop = -0.1 + ((at < 0 ? 0 : at * hop % shownCount) / (shownCount - 1)) * 0.18;
			if (n.dropped) {
				n.wx = n.wy = 0;
				n.sx = core.x;
				n.sy = core.y;
				continue;
			}
			n.sx = n.cx + n.wx;
			n.sy = n.cy + n.wy;
			const w = n.boxW, h = n.boxH;
			n.art.style.width = w + 'px';
			n.art.style.height = h + 'px';
			n.frame.setAttribute('viewBox', -w / 2 + ' ' + -h / 2 + ' ' + w + ' ' + h);
			let d = n.shape;
			if (d) {
				// two bubbles trailing back towards the bulb
				const dx = core.x - n.cx, dy = core.y - n.cy, len = Math.hypot(dx, dy) || 1;
				const rim = 1 / Math.hypot(dx / len / n.a, dy / len / n.b);
				[[12, 4.5], [21, 2.8]].forEach(([out, r]) => {
					const x = dx / len * (rim + out), y = dy / len * (rim + out);
					// no bubble inside the room kept round the bulb's rays
					if (overlap({ x: n.cx + x, y: n.cy + y, w: r * 2, h: r * 2 }, bulbBox, 0)) return;
					d += 'M' + (x - r).toFixed(1) + ' ' + y.toFixed(1) + 'a' + r + ' ' + r + ' 0 1 0 ' + r * 2 + ' 0a' + r + ' ' + r + ' 0 1 0 ' + -r * 2 + ' 0';
				});
			}
			n.frameLine.setAttribute('d', d);
			n.doodle.node.setAttribute('width', n.d);
			n.doodle.node.setAttribute('height', n.d);
			n.doodle.node.style.left = (w - n.d) / 2 + n.dx + 'px';
			n.doodle.node.style.top = (h - n.d) / 2 + n.dy + 'px';
			// not drawn yet: set here so the first frame has nothing left to do
			for (const path of [...n.doodle.paths, n.frameLine]) dash(path, 0);
			n.drawn = 0;
			yield;
		}
	}

	// ---------- Frame ----------

	function drawDust(p) {
		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		if (!dust.width) {
			dust.width = Math.round(W * dpr);
			dust.height = Math.round(H * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, W, H);
		ctx.fillStyle = '#E6ECF8';
		const faded = 1 - 0.75 * ramp(p, 0.25, 0.55);
		for (const [x, y, r, a] of specks) {
			ctx.globalAlpha = a * faded;
			ctx.fillRect(x, y, r, r);
		}
		for (const n of notes) {
			const t = ramp(p, n.start, n.start + 0.055);
			if (t <= 0 || t >= 1 || n.dropped) continue;
			ctx.globalAlpha = 0.55 * (1 - t);
			const spread = 1 - (1 - t) * (1 - t);
			for (const [angle, reach, r] of n.puff) {
				ctx.beginPath();
				ctx.arc(n.sx + Math.cos(angle) * reach * (n.w * 0.35 + 30 * spread),
					n.sy + Math.sin(angle) * reach * (n.h * 0.35 + 24 * spread) + 14 * t * t, r, 0, Math.PI * 2);
				ctx.fill();
			}
		}
		ctx.globalAlpha = 1;
	}

	// stroke a path in, 0 to 1
	function dash(path, t) {
		path.style.strokeDasharray = '1 1';
		path.style.strokeDashoffset = (1 - t).toFixed(3);
		path.style.opacity = t > 0 ? 1 : 0;
	}

	function publish(s) {
		stage.style.setProperty('--spark-x', s.point.x.toFixed(1) + 'px');
		stage.style.setProperty('--spark-y', s.point.y.toFixed(1) + 'px');
		stage.style.setProperty('--spark', s.travel.toFixed(3));
		stage.style.setProperty('--written', s.written.toFixed(3));
	}

	function render() {
		queued = false;
		if (dead || !pinned) return;
		const view = window.innerHeight;
		const rect = track.getBoundingClientRect();
		// progress counts in units of three screens; the track ends at .8
		let raw = -rect.top / Math.max(1, H * 3);
		// keyboard focus inside the stage shows the finished canvas, so nothing focused is ever unseen
		const active = document.activeElement;
		if (active && track.contains(active) && active.matches(':focus-visible')) raw = 1;
		// for the trail: the wire into the bulb, then the spark that leaves it
		stage.style.setProperty('--bulb-on', ramp(raw, -0.13, -0.1).toFixed(3));
		stage.style.setProperty('--bulb-rubbed', ramp(raw, 0.25, 0.295).toFixed(3));
		if (ready) publish(spark(raw));
		if (rect.top > view * 1.5 || rect.bottom < -view * 0.5) {
			dust.width = dust.height = 0;
			return;
		}
		if (!ready) {
			if (rect.top > view) return;
			finish();
		}
		const p = clamp(raw, 0, 1);

		// order: ideas held, bulb gathers .25, spark travels .29, writes .35 to .52 while the ideas
		// regroup, arrows and names by .63, then a long hold
		const light = spark(raw);
		sayA.style.transform = 'translateX(' + (shift * (1 - ease(ramp(p, 0.26, 0.31)))).toFixed(1) + 'px)';
		sayB.style.clipPath = light.written >= 1 ? 'none' : 'inset(-40% ' + (101 - light.written * 101).toFixed(1) + '% -40% -5%)';
		sayB.style.visibility = light.written > 0 ? 'visible' : 'hidden';
		stage.style.setProperty('--smear', 1 - 0.7 * ramp(p, 0.25, 0.55));

		const now = performance.now();
		// the bulb draws itself and switches on; then its light gathers into a spark at the base
		const inked = ramp(raw, -0.24, -0.13), lit = ramp(raw, -0.13, -0.1), gather = ramp(raw, 0.25, 0.295);
		const rubbed = ramp(raw, 0.32, 0.36);
		bulbLines.forEach((path, i) => dash(path, ramp(inked, i * 0.18, 0.46 + i * 0.18) * (1 - gather)));
		rays.forEach((path, i) => dash(path, ramp(lit, i * 0.08, 0.5 + i * 0.08)));
		const shrink = (x, y, k) => 'translate(' + x + ' ' + y + ') scale(' + k.toFixed(3) + ') translate(' + -x + ' ' + -y + ')';
		raysGroup.setAttribute('transform', shrink(50, 55, 1 - gather * 0.65));
		raysGroup.style.opacity = 1 - gather;
		// warm yellow turning orange as it closes in
		bulbFill.setAttribute('transform', shrink(50, 109, Math.max(0.001, 1 - gather)));
		bulbFill.style.fill = 'rgb(255,' + Math.round(237 - 99 * gather) + ',' + Math.round(168 - 107 * gather) + ')';
		bulbFill.style.opacity = gather >= 1 ? 0 : 0.9 * lit;
		bulb.style.transform = 'translate(' + (core.x - core.size / 2).toFixed(1) + 'px,' + (core.y - core.size * 0.6).toFixed(1) + 'px)';

		// the spark hands over to the trail once the sentence is written
		const glow = ramp(gather, 0.4, 1) * (1 - ramp(raw, 0.525, 0.56));
		const flying = light.travel > 0 && light.travel < 1;
		embers.forEach((ember, k) => {
			const point = k ? light.at(clamp(light.travel - k * 0.045, 0, 1)) : light.point;
			ember.style.transform = 'translate(' + point.x.toFixed(1) + 'px,' + point.y.toFixed(1) + 'px) scale(' + (1 - k * 0.13).toFixed(2) + ')';
			ember.style.opacity = (k ? (flying ? 0.5 - k * 0.08 : 0) : glow).toFixed(3);
		});
		const drift = ramp(raw, 0.12, 0.15);
		for (const n of notes) {
			const f = ramp(p, n.start, n.start + FLIGHT);
			const e = ease(f);
			const q = n.dropped ? 1 : ramp(raw, n.pop, n.pop + 0.055);
			const out = 1 - Math.pow(1 - q, 3);
			const float = drift * (1 - e);
			const fx = Math.sin(now / 1300 + n.phase) * 3 * float, fy = Math.cos(now / 1700 + n.phase) * 3 * float;
			// where the word sits while it is still an idea: on its way out of the bulb, or at rest;
			// one that had no room just rises into its card
			const arc = Math.sin(Math.PI * out) * 40;
			const pop = 0.25 + 0.75 * out;
			const ix = n.dropped ? n.tx : core.x + (n.cx - core.x) * out + fx;
			const iy = n.dropped ? n.ty + 24 : core.y + (n.cy - core.y) * out - arc + fy;
			// the word's place within its idea, turned with the idea's tilt
			const turn = n.a0 * Math.PI / 180;
			const ox = ix + (n.wx * Math.cos(turn) - n.wy * Math.sin(turn)) * pop;
			const oy = iy + (n.wx * Math.sin(turn) + n.wy * Math.cos(turn)) * pop;
			const dx = n.tx - ox, dy = n.ty - oy;
			// quadratic curve, bowed to one side of the straight line
			const cx = clamp(ox + dx / 2 - dy * n.bend, 0, W);
			const cy = clamp(oy + dy / 2 + dx * n.bend, 0, H);
			const u = 1 - e;
			const x = u * u * ox + 2 * u * e * cx + e * e * n.tx;
			const y = u * u * oy + 2 * u * e * cy + e * e * n.ty;
			// land at the card's type size (Caveat runs smaller than Baskerville)
			const end = Math.min(n.font * 1.15 / n.size, n.textW * 1.05 / n.w);
			const scale = (1 + (end - 1) * e) * (1 + 0.12 * Math.sin(Math.PI * f)) * pop;
			const s = n.el.style;
			s.transform = 'translate(' + (x - n.w / 2).toFixed(1) + 'px,' + (y - n.h / 2).toFixed(1) + 'px) rotate(' + (n.a0 * u).toFixed(2) + 'deg) scale(' + scale.toFixed(3) + ')';
			const seen = n.dropped ? f > 0 : q > 0;
			s.opacity = seen ? (n.dropped ? ramp(f, 0, 0.5) : 1) * (1 - ramp(f, 0.8, 1)) : 0;
			s.visibility = f >= 1 ? 'hidden' : 'visible';
			const written = n.dropped ? 1 : ramp(q, 0.35, 0.95);
			s.clipPath = written >= 1 ? 'none' : 'inset(-30% ' + (110 - written * 130).toFixed(1) + '% -30% -20%)';

			if (!n.dropped) {
				// the doodle shrinks away into its own word as that takes off
				const k = ramp(f, 0, 0.45);
				const ax = ix + (x - ix) * k, ay = iy + (y - iy) * k;
				const a = n.art.style;
				a.transform = 'translate(' + (ax - n.boxW / 2).toFixed(1) + 'px,' + (ay - n.boxH / 2).toFixed(1) + 'px) rotate(' + (n.a0 * u).toFixed(2) + 'deg) scale(' + (pop * (1 - k)).toFixed(3) + ')';
				a.opacity = q > 0 ? 1 - k : 0;
				a.visibility = k >= 1 ? 'hidden' : 'visible';
				if (n.drawn !== q) {
					n.drawn = q;
					const strokes = n.doodle.paths.length;
					n.doodle.paths.forEach((path, i) => dash(path, ramp(q, 0.2 + 0.45 * i / strokes, 0.55 + 0.45 * i / strokes)));
					dash(n.frameLine, ramp(q, 0.45, 1));
				}
				n.frame.style.opacity = 0.7 * (1 - rubbed);
			}

			n.card.style.opacity = ramp(f, 0.78, 1);
			const drawn = ramp(p, n.start + FLIGHT * 0.82, n.start + FLIGHT * 1.15);
			n.rect.style.strokeDashoffset = 1 - drawn;
			n.rect.style.opacity = drawn > 0 ? 1 : 0;
		}
		// the gentle float needs frames of its own while the ideas are out
		if (raw > 0.12 && raw < 0.45 && !document.hidden) queue();

		board.style.setProperty('--frame', ramp(p, 0.36, 0.5));
		columns.forEach((column, col) => {
			column.style.opacity = ramp(p, columnStart[col] - 0.03, columnStart[col] + 0.05);
			// names dim as the arrows start, then light one by one and stay lit
			const dim = 1 - 0.45 * ramp(p, 0.52, 0.55);
			const at = 0.565 + col * 0.013;
			headings[col].style.opacity = (dim + (1 - dim) * ramp(p, at - 0.01, at + 0.01)).toFixed(3);
		});
		nexts.forEach((arrow, i) => {
			const t = ramp(p, 0.55 + i * 0.008, 0.565 + i * 0.008);
			arrow.style.clipPath = 'inset(-50% ' + (100 - t * 110).toFixed(1) + '% -50% -10%)';
			arrow.style.opacity = t > 0 ? 1 : 0;
		});
		if (returnArrow) {
			const t = ramp(p, 0.575, 0.61);
			const path = returnLine.querySelector('path');
			path.style.strokeDasharray = '1 1';
			path.style.strokeDashoffset = 1 - t;
			returnLine.style.opacity = t > 0 ? 1 : 0;
			returnHead.style.opacity = ramp(p, 0.605, 0.615);
		}
		// the board is a link: only clickable once it can be seen
		board.style.pointerEvents = p > 0.45 ? '' : 'none';
		const shown = ramp(p, 0.59, 0.63);
		foot.style.opacity = shown;
		foot.style.pointerEvents = shown > 0.5 ? '' : 'none';

		drawDust(p);
	}

	const queue = () => {
		if (!queued) {
			queued = true;
			requestAnimationFrame(render);
		}
	};
	let pending = 0;
	const relayout = () => {
		cancelAnimationFrame(pending);
		pending = requestAnimationFrame(layout);
	};

	function teardown() {
		dead = true;
		job = null;
		removeEventListener('scroll', queue);
		removeEventListener('resize', resized);
		section.classList.remove('is-chalk', 'is-tight');
		placeHead(false);
		section.classList.remove('head-out');
		unstyle();
		sayB.style.visibility = '';
		dust.remove();
		layer.remove();
	}

	addEventListener('scroll', queue, { passive: true });
	// a phone's toolbar sliding is a resize too, but the stage keeps its size
	const resized = () => {
		if (stage.clientWidth !== W || stage.clientHeight !== H) relayout();
	};
	addEventListener('resize', resized);
	track.addEventListener('focusin', queue);
	track.addEventListener('focusout', queue);
	// home-opening.js drops .is-scrub if its data fails: fall back to the static board
	new MutationObserver((_, observer) => {
		if (root.classList.contains('is-scrub')) return;
		observer.disconnect();
		teardown();
	}).observe(root, { attributes: true, attributeFilter: ['class'] });

	// get ready while the bridge is on screen, ahead of the stage
	const bridge = document.querySelector('.bridge');
	const start = () => {
		wanted = true;
		pump();
	};
	if (bridge && window.IntersectionObserver) {
		new IntersectionObserver((entries, observer) => {
			if (!entries.some(entry => entry.isIntersecting)) return;
			observer.disconnect();
			start();
		}).observe(bridge);
	} else start();

	layout();
	Promise.all([document.fonts.load('500 40px "Caveat"'), document.fonts.load('500 16px "Lato"'), document.fonts.load('700 20px "Lato"'), document.fonts.ready]).catch(() => {}).then(relayout);
})();
