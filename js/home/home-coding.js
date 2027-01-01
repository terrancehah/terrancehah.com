(function () {
	'use strict';

	const section = document.querySelector('section.coding');
	const stage = section && section.querySelector('.code-stage');
	if (!stage) return;

	const root = document.documentElement;
	const plate = document.querySelector('section.plate');
	const area = stage.querySelector('.code-page');
	const page = stage.querySelector('.page');
	const heading = page.querySelector('h2');
	const lead = page.querySelector('.lead');
	const cards = stage.querySelector('.builds');
	const builds = [...cards.querySelectorAll('li')];
	const view = stage.querySelector('.editor-view');
	const list = stage.querySelector('.editor-lines');
	const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
	const ramp = (v, a, b) => clamp((v - a) / (b - a), 0, 1);
	const LINE = 22;
	const reduced = matchMedia('(prefers-reduced-motion: reduce)');
	const make = (tag, className, parent, before) => {
		const node = document.createElement(tag);
		node.className = className;
		node.setAttribute('aria-hidden', 'true');
		parent.insertBefore(node, before || null);
		return node;
	};
	const caret = make('span', 'caret', view);
	const trail = make('span', 'cur-line', view);
	// old-face copies of the heading and lead, for the cross-fade when the font changes
	const ghosts = [heading, lead].map(source => {
		const ghost = make('div', 'cd-ghost', area);
		ghost.innerHTML = source.innerHTML;
		return ghost;
	});
	// padding, drawn the way a browser's inspector shows it
	const zones = ['top', 'right', 'bottom', 'left'].map(side => {
		const zone = make('div', 'pad-zone pad-' + side, area, page);
		zone.label = make('span', 'pad-label', zone);
		return zone;
	});

	// states the page goes through as layout rules land: bare, font, heading size, padding
	const STATES = [[], ['on-font'], ['on-font', 'on-h2'], ['on-font', 'on-h2', 'on-pad']];
	let boxes = null;
	let pad = [0, 0];
	let tweens = [];
	let origin = { x: 0, y: 0 };
	let gutter = 38;
	let timedEnd = 0;
	let aim = { x: 0, line: 0, scroll: 0 };
	let shown = null;
	let gliding = 0;
	let last = 0;
	let textX = 0;
	let textKey = '';

	let doc = null;
	let upright = false;
	let W = 0;
	let H = 0;
	let viewH = 0;
	let queued = false;
	let near = false;
	let typing = 0;
	let lastTyped = -1;

	// The values typed in the editor are the values applied to the page: one source for both
	function config() {
		if (upright) {
			const phone = W < 600;
			return {
				h2: H < 700 || W < 360 ? '2.25rem' : phone ? '2.5rem' : '4rem',
				font: !phone ? '1.5rem' : H < 700 ? '1.125rem' : '1.25rem',
				pad: phone ? '3vh 6vw' : '6vh 8vw'
			};
		}
		return {
			h2: H < 760 || W < 1100 ? '3.5rem' : '4.5rem',
			font: H < 760 || W < 1100 ? '1.25rem' : '1.5rem',
			pad: H >= 800 && W >= 1100 ? '12vh 8vw' : '7vh 5vw'
		};
	}

	// one file, typed top to bottom; each line is a list of [colour, text]
	const line = (indent, parts, more) => ({ parts: [['pun', indent], ...parts], ...more });
	const tag = (name, slash, more) => line('', [['pun', slash ? '</' : '<'], ['sel', name], ['pun', '>']], { cost: 2, ...more });
	const open = sel => line('  ', [['sel', sel], ['pun', ' {']], { cost: 2 });
	const rule = (prop, value, more) => line('    ', [['sel', prop], ['pun', ': '], ['val', value], ['pun', ';']], more);
	const inline = (sel, prop, value, fx) => line('  ', [['sel', sel], ['pun', ' { '], ['sel', prop], ['pun', ': '], ['val', value], ['pun', '; }']], { fx });
	const call = (name, more) => line('  ', [['sel', 'build'], ['pun', '('], ['val', '"' + name + '"'], ['pun', ');']], more);

	function compose(cfg) {
		const css = [
			tag('style'),
			open('body'),
			rule('background', '#101F42', { fx: 'bg' }),
			// typed almost at once, so black words never sit on navy
			rule('color', '#E6ECF8', { fx: 'color', cost: 0.5 }),
			rule('font', cfg.font + ' Baskervville', { fx: 'font' }),
			line('  ', [['pun', '}']], { cost: 2 }),
			inline('h2', 'font-size', cfg.h2, 'h2'),
			inline('.page', 'padding', cfg.pad, 'pad')
		];
		const rest = [
			tag('style', true),
			line('', [], { cost: 2 }),
			tag('script'),
			call('Notion Syllabus Planner', { build: 0 }),
			call('Travel-Rizz', { build: 1 }),
			call('Philosophy Sphere', { build: 2 }),
			call('Running Posture Analyser', { build: 3 }),
			// no pause after it: the finished state holds from there
			call('OneCraft', { last: true }),
			// closed by the editor itself, so the caret stays on the last call
			tag('script', true, { cost: 0 })
		];
		const lines = css.concat(rest);
		for (const item of lines) {
			item.length = item.parts.reduce((n, p) => n + p[1].length, 0);
			if (item.cost === undefined) item.cost = item.length + (item.build === undefined ? (item.last ? 0 : 1) : 6);
			item.typed = -1;
			item.node = document.createElement('li');
		}
		return { lines, styled: css.length };
	}

	// where the heading and lead sit in each state, read once per size
	function measure() {
		const before = stage.className;
		for (const node of [heading, lead]) node.style.transform = '';
		const origin0 = area.getBoundingClientRect();
		boxes = STATES.map(state => {
			stage.className = ['code-stage', 'is-quiet', ...state].join(' ');
			return [heading, lead].map(node => {
				const r = node.getBoundingClientRect();
				const s = getComputedStyle(node);
				return { x: r.left - origin0.left, y: r.top - origin0.top, w: r.width, size: parseFloat(s.fontSize) || 16, family: s.fontFamily, weight: s.fontWeight, height: s.lineHeight };
			});
		});
		const s = getComputedStyle(page);
		pad = [parseFloat(s.paddingTop) || 0, parseFloat(s.paddingLeft) || 0];
		stage.className = before;
		ghosts.forEach((ghost, i) => {
			const b = boxes[0][i];
			Object.assign(ghost.style, { fontFamily: b.family, fontSize: b.size + 'px', fontWeight: b.weight, lineHeight: b.height });
		});
		const base = stage.getBoundingClientRect();
		const v = view.getBoundingClientRect();
		origin = { x: v.left - base.left, y: v.top - base.top };
		gutter = W <= 340 ? 2 : 38;
		textKey = '';
	}

	// Each line gets a stretch of scroll [a, b] in px. A layout change gets its own stretch,
	// long enough that nothing travels more than about 11px in 20px of scrolling.
	function schedule(end) {
		timedEnd = end;
		const total = 1.65 * H;
		const unit = clamp(H * 0.0028, 2, 3);
		const travel = (from, to, widths) => Math.max(...[0, 1].flatMap(i => [
			Math.abs(boxes[to][i].x - boxes[from][i].x),
			Math.abs(boxes[to][i].y - boxes[from][i].y),
			// growing in place reads calmer than moving, so it may go faster
			widths ? Math.abs(boxes[to][i].w - boxes[from][i].w) * 0.45 : 0
		])) * 20 / 11;
		const lines = doc.lines;
		let s = total * 0.05;
		for (const item of lines.slice(0, doc.styled)) {
			item.a = s;
			item.b = s += item.cost * unit;
			if (item.fx === 'font') {
				tweens[0] = [s, s += Math.max(H * 0.08, travel(0, 1, false))];
			} else if (item.fx === 'h2') {
				tweens[1] = [s, s += Math.max(H * 0.08, travel(1, 2, true))];
			} else if (item.fx === 'pad') {
				const need = Math.max(travel(2, 3, false), pad[0] * 20 / 11, pad[1] * 20 / 11);
				tweens[2] = [item.a, Math.max(s + H * 0.12, item.a + need)];
				s = tweens[2][1];
			}
		}
		const rest = lines.slice(doc.styled);
		const each = Math.max(0, total * end - s) / rest.reduce((n, item) => n + item.cost, 0);
		for (const item of rest) {
			item.a = s;
			item.b = s += item.cost * each;
		}
	}

	// the heading and lead drawn part-way between two real layouts, using transforms only
	function arrange(s) {
		const t = tweens.map(([a, b]) => ramp(s, a, b));
		t.forEach((v, i) => stage.classList.toggle(['on-font', 'on-h2', 'on-pad'][i], v > 0));
		const k = t[2] > 0 ? 3 : t[1] > 0 ? 2 : t[0] > 0 ? 1 : 0;
		[heading, lead].forEach((node, i) => {
			const now = boxes[k][i];
			let x = boxes[0][i].x;
			let y = boxes[0][i].y;
			t.forEach((v, n) => {
				x += v * (boxes[n + 1][i].x - boxes[n][i].x);
				y += v * (boxes[n + 1][i].y - boxes[n][i].y);
			});
			const small = boxes[1][i].size / boxes[2][i].size;
			const scale = k >= 2 ? small + (1 - small) * t[1] : 1;
			node.style.transform = 'translate(' + (x - now.x).toFixed(2) + 'px, ' + (y - now.y).toFixed(2) + 'px) scale(' + scale.toFixed(4) + ')';
			const fading = t[0] > 0 && t[0] < 1;
			// the new type sweeps over the old from the left, so the two never lie on top of each other
			const edge = (t[0] * Math.max(...[0, 1].flatMap(n => [boxes[n][0].w, boxes[n][1].w]))).toFixed(1);
			node.style.clipPath = fading ? 'inset(-20% calc(100% - ' + edge + 'px) -20% -2px)' : '';
			ghosts[i].style.opacity = fading ? 1 : 0;
			ghosts[i].style.clipPath = fading ? 'inset(-20% -2px -20% ' + edge + 'px)' : '';
			ghosts[i].style.transform = 'translate(' + x.toFixed(2) + 'px, ' + y.toFixed(2) + 'px)';
		});
		// the green zones slide in from the edges with the text, then fade
		const fade = t[2] <= 0 ? 0 : 1 - ramp(s, tweens[2][1], tweens[2][1] + H * 0.08);
		zones.forEach((zone, i) => {
			const away = (1 - t[2]) * 100;
			zone.style.opacity = fade;
			zone.style.transform = ['translateY(' + -away + '%)', 'translateX(' + away + '%)', 'translateY(' + away + '%)', 'translateX(' + -away + '%)'][i];
		});
	}

	// the cursor and the editor's scroll ease in time, so a new line never makes them jump
	function glide(now) {
		gliding = 0;
		const snap = !shown || stage.classList.contains('is-quiet');
		const k = snap ? 1 : 1 - Math.exp(-Math.min(64, Math.max(16, now - last)) / 55);
		last = now;
		if (snap) shown = { ...aim };
		let moving = false;
		for (const key of ['x', 'line', 'scroll']) {
			shown[key] += (aim[key] - shown[key]) * k;
			if (Math.abs(aim[key] - shown[key]) < 0.3) shown[key] = aim[key];
			else moving = true;
		}
		const y = shown.line - shown.scroll;
		list.style.transform = 'translateY(' + -shown.scroll.toFixed(2) + 'px)';
		caret.style.transform = 'translate(' + shown.x.toFixed(2) + 'px, ' + (y + 2).toFixed(2) + 'px)';
		trail.style.transform = 'translate(0, ' + (y + 20).toFixed(2) + 'px) scaleX(' + (shown.x / 100).toFixed(4) + ')';
		stage.style.setProperty('--caret-x', (origin.x + shown.x).toFixed(1) + 'px');
		stage.style.setProperty('--caret-y', (origin.y + y + 21).toFixed(1) + 'px');
		if (moving) gliding = requestAnimationFrame(glide);
	}

	// a spark carries the eye from the finished line to what it changed
	function spark(target) {
		if (!target || reduced.matches || !shown) return false;
		const node = make('i', 'spark', stage);
		if (!node.animate) {
			node.remove();
			return false;
		}
		const base = stage.getBoundingClientRect();
		const r = target.getBoundingClientRect();
		const from = [origin.x + aim.x + 4, origin.y + aim.line - aim.scroll + 11];
		const to = [r.left - base.left + Math.min(r.width / 2, 160), r.top - base.top + r.height / 2];
		const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
		const at = p => 'translate(' + p[0].toFixed(1) + 'px, ' + p[1].toFixed(1) + 'px) rotate(' + turn.toFixed(3) + 'rad)';
		const flight = node.animate([{ transform: at(from), opacity: 1 }, { opacity: 1, offset: 0.85 }, { transform: at(to), opacity: 0 }], { duration: 350, easing: 'ease-in', fill: 'forwards' });
		flight.onfinish = () => node.remove();
		return true;
	}

	function write(cfg) {
		stage.style.setProperty('--h2', cfg.h2);
		stage.style.setProperty('--font', cfg.font);
		stage.style.setProperty('--pad', cfg.pad);
		doc = compose(cfg);
		list.textContent = '';
		for (const item of doc.lines) list.appendChild(item.node);
		const [tall, wide = tall] = cfg.pad.split(' ');
		area.style.setProperty('--pad-y', tall);
		area.style.setProperty('--pad-x', wide);
		zones.forEach((zone, i) => {
			zone.label.textContent = i % 2 ? wide : tall;
		});
	}

	function type(line, n) {
		if (line.typed === n) return;
		line.typed = n;
		line.node.textContent = '';
		let left = n;
		for (const [kind, text] of line.parts) {
			if (left <= 0) break;
			const span = document.createElement('span');
			span.className = 't-' + kind;
			span.textContent = text.slice(0, left);
			line.node.appendChild(span);
			left -= text.length;
		}
	}

	function layout(force) {
		const w = stage.clientWidth;
		const h = stage.clientHeight;
		if (!force && w === W && h === H) return;
		W = w;
		H = h;
		upright = matchMedia('(max-width: 820px), (orientation: portrait)').matches;
		write(config());
		viewH = view.clientHeight;
		measure();
		timedEnd = 0;
	}

	function draw() {
		queued = false;
		if (!root.classList.contains('is-scrub')) return;
		if (!doc) layout(true);
		const r = section.getBoundingClientRect();
		// with the popup, typing takes the first 165svh, the finished page holds for 50svh,
		// and it then stands still behind the popup
		const popup = Boolean(plate && plate.classList.contains('oc-live'));
		const total = 1.65 * H;
		const s = clamp(-r.top, 0, total);
		const end = popup ? 0.97 : 0.94;
		if (end !== timedEnd) schedule(end);
		const quiet = stage.classList.contains('is-quiet');
		viewH = view.clientHeight;

		let active = 0;
		let typed = 0;
		const finished = [];
		doc.lines.forEach((item, i) => {
			const part = item.b > item.a ? ramp(s, item.a, item.b) : Number(s >= item.a - 0.01);
			const done = part > 1 - 1e-6;
			const n = Math.floor(part * item.length + 1e-6);
			typed += n;
			type(item, n);
			item.node.classList.toggle('is-ahead', i > 0 && s <= item.a && !(done && !item.cost));
			if (done !== item.done) {
				const fresh = done && item.done === false && !quiet && Boolean(item.fx || item.build !== undefined || item.last);
				item.node.classList.toggle('is-hit', fresh);
				if (fresh) finished.push(item);
				item.done = done;
				if (item.build !== undefined && !done) builds[item.build].classList.remove('has-spark');
			}
			if (item.fx === 'bg' || item.fx === 'color') stage.classList.toggle('on-' + item.fx, done);
			if (item.cost && s > item.a) active = i;
		});
		arrange(s);
		// all four built and not yet covered by the popup, 215svh down: they pulse in turn
		cards.classList.toggle('is-ready', s >= total * end && r.bottom > 0 && (!popup || -r.top <= 2.15 * H));

		doc.lines.forEach((item, i) => item.node.classList.toggle('is-active', i === active));
		// how far along the line the cursor stands (read only when the text changes)
		const node = doc.lines[active].node;
		const key = active + ':' + doc.lines[active].typed + ':' + W;
		if (key !== textKey) {
			textKey = key;
			const text = node.lastChild;
			textX = text ? 2 + text.offsetLeft + text.offsetWidth : gutter;
		}
		aim = { x: textX, line: active * LINE, scroll: Math.max(0, (active + 2) * LINE - viewH) };
		cancelAnimationFrame(gliding);
		glide(performance.now());

		// one line at a time gets a spark; a fast scroll finishes several and gets none
		let sent = null;
		if (finished.length === 1) {
			const item = finished[0];
			const target = item.build !== undefined ? builds[item.build] : item.fx === 'font' ? lead : item.fx ? heading : null;
			if (spark(target)) sent = item;
		}
		doc.lines.forEach(item => {
			if (item.build === undefined) return;
			const tile = builds[item.build];
			if (item === sent) tile.classList.add('has-spark');
			tile.classList.toggle('is-built', item.done);
		});

		if (typed !== lastTyped) {
			if (lastTyped >= 0) {
				stage.classList.add('is-typing');
				clearTimeout(typing);
				typing = setTimeout(() => stage.classList.remove('is-typing'), 300);
			}
			lastTyped = typed;
		}
	}

	function request() {
		if (queued || !near) return;
		queued = true;
		requestAnimationFrame(draw);
	}

	// draw without transitions: first paint, resize, and arriving from elsewhere
	function settle() {
		if (!root.classList.contains('is-scrub')) return;
		stage.classList.add('is-quiet');
		draw();
		requestAnimationFrame(() => requestAnimationFrame(() => stage.classList.remove('is-quiet')));
	}

	// keyboard users: bring a focused card to where all four are built and uncovered. Only right
	// after the Tab key, never for a click: the page must not move by itself
	let tabbed = -Infinity;
	addEventListener('keydown', event => {
		if (event.key === 'Tab') tabbed = performance.now();
	}, true);
	cards.addEventListener('focusin', event => {
		if (!root.classList.contains('is-scrub') || performance.now() - tabbed > 300) return;
		// focusing may have nudged the clipped boxes
		stage.scrollTop = 0;
		area.scrollTop = 0;
		if (!event.target.matches(':focus-visible')) return;
		const popup = Boolean(plate && plate.classList.contains('oc-live'));
		const top = section.getBoundingClientRect().top;
		const box = event.target.getBoundingClientRect();
		// finished from the end of the typing until the popup starts, 215svh down
		const built = -top >= 1.65 * H * (popup ? 0.97 : 0.94) && (!popup || -top <= 2.15 * H);
		if (built && box.top >= 0 && box.bottom <= H) return;
		homeScroll.to(top + scrollY + Math.min(1.9 * H, section.offsetHeight - H));
		settle();
	});

	section.classList.add('is-live');
	try {
		settle();
	} catch (error) {
		section.classList.remove('is-live');
		throw error;
	}

	// the popup script runs after this one and says whether there is a popup
	document.addEventListener('DOMContentLoaded', settle);
	addEventListener('scroll', request, { passive: true });
	addEventListener('resize', () => {
		if (!root.classList.contains('is-scrub')) return;
		layout(false);
		if (near) settle();
	});
	new IntersectionObserver(entries => {
		near = entries[entries.length - 1].isIntersecting;
		// one last pass on leaving, so a long jump still ends in the right state
		settle();
	}, { rootMargin: '25% 0px' }).observe(section);
	if (document.fonts) document.fonts.ready.then(() => {
		if (!root.classList.contains('is-scrub')) return;
		layout(true);
		settle();
	});
})();
