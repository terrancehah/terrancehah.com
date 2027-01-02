// Articles, Projects and Playground: the trail through the list. It starts under the heading, passes every
// stop and ends at the oldest one. It grows with the scroll, one to one, and never moves the page.
// Where the svg has class="binary" (Projects) it is written in 0s and 1s instead: all of them are there
// from the start, faded, and they light up one by one as the scroll passes them. A short branch runs from
// the line to each project; a card's border is written in blue and lights from where the branch meets it.
// A project is dark and switched off until its branch arrives, then powers on (site-lists.css).
// The digits are real text in 8-bit binary: the line spells the site's owner, each border its project.
(() => {
	const root = document.documentElement;
	const main = document.querySelector('main');
	const svg = main.querySelector('.trail');
	const path = svg.querySelector('path');
	const stops = [...main.querySelectorAll('.stop')];
	const heading = main.querySelector('h1');
	let points = [], lengths = [], total = 1, queued = false;
	const binary = svg.classList.contains('binary');
	let digits = [], borders = [], cursor = null;
	const OWNER = 'Terrance Hah';
	const TAIL = 56; // how far the line runs on past the last project, to the cursor
	// the i-th bit of the text, eight to a letter, over and over
	const bit = (text, i) => String((text.charCodeAt(Math.floor(i / 8) % text.length) >> (7 - i % 8)) & 1);
	const shape = (parent, name, attributes) => {
		const node = document.createElementNS(svg.namespaceURI, name);
		for (const key in attributes) node.setAttribute(key, attributes[key]);
		parent.appendChild(node);
		return node;
	};
	// every digit stands upright, so down a side they need more room than along a line
	const ACROSS = 0.68, DOWN = 0.94; // spacing, in font sizes
	const glyph = (parent, value, x, y, size) => {
		const node = shape(parent, 'text', { x: x.toFixed(1), y: y.toFixed(1), 'font-size': size });
		node.textContent = value;
		return node;
	};
	// each digit is either faded or lit
	const shade = (digit, lit) => {
		if (lit === digit.lit) return;
		digit.lit = lit;
		digit.node.classList.toggle('is-lit', lit);
	};

	// For each project: a branch from the line, and for a card its border too. The border is inside the
	// link, so it moves when the card is pressed.
	function frame() {
		const small = main.clientWidth < 700;
		const size = small ? 9 : 10;
		borders.forEach(border => {
			if (border.svg) border.svg.remove();
			border.branch.forEach(mark => mark.node.remove());
		});
		borders = [];
		const base = main.getBoundingClientRect();
		stops.forEach((stop, i) => {
			const card = stop.closest('.cards') && stop.querySelector('a');
			const target = card || stop.querySelector('.logo');
			if (!target) return;
			// the branch: orange digits from the line to the card, or to Pacey's name (the dot, which is not
			// shown, marks where they part)
			const dot = stop.querySelector('.dot').getBoundingClientRect();
			const y = dot.top - base.top + dot.height / 2;
			const from = dot.left - base.left + dot.width / 2 + size * 0.5;
			const gap = target.getBoundingClientRect().left - base.left - from - (card ? 0 : 4);
			const pitch = gap / Math.max(1, Math.round(gap / (size * 0.72)));
			const branch = [];
			for (let at = pitch / 2, k = 0; at < gap; at += pitch, k++) {
				branch.push({ node: glyph(svg, bit(OWNER, k), from + at, y, size), at });
			}
			if (!card) {
				// no border to light, but it switches on as soon after the line arrives as a card does
				borders.push({ marks: [], branch, index: i, gap, reach: gap + 500 });
				return;
			}
			card.classList.add('is-written');
			const name = card.querySelector('.title').textContent.trim();
			const w = card.offsetWidth, h = card.offsetHeight, r = 12;
			const own = shape(card, 'svg', { class: 'border', 'aria-hidden': 'true', width: w, height: h });
			// clockwise from the top left corner, so the name reads from there
			const outline = document.createElementNS(svg.namespaceURI, 'path');
			outline.setAttribute('d', `M${r} 1H${w - r}Q${w - 1} 1 ${w - 1} ${r}V${h - r}Q${w - 1} ${h - 1} ${w - r} ${h - 1}H${r}Q1 ${h - 1} 1 ${h - r}V${r}Q1 1 ${r} 1Z`);
			const round = outline.getTotalLength();
			// how far round the middle of the left side is, which faces the line
			const start = round - (h / 2 - r) - (r - 1) * 1.6;
			const marks = [];
			for (let from = 0, k = 0; ; k++) {
				const a = outline.getPointAtLength(from);
				const b = outline.getPointAtLength(from + 3);
				const pitch = size * (Math.abs(b.y - a.y) > Math.abs(b.x - a.x) ? DOWN : ACROSS);
				if (from + pitch > round) break;
				const at = from + pitch / 2;
				const p = outline.getPointAtLength(at);
				// it lights both ways from there, after the branch
				const away = Math.abs(at - start);
				marks.push({ node: glyph(own, bit(name, k), p.x, p.y, size), at: gap + Math.min(away, round - away) });
				from += pitch;
			}
			borders.push({ svg: own, marks, branch, index: i, gap, reach: round / 2 + gap });
		});
	}

	// share of each border that is lit, both ways round from the line's side
	function spread(share) {
		borders.forEach(({ marks, branch, index, gap, reach }) => {
			const front = share(index) * (reach + 1);
			for (const mark of [...branch, ...marks]) shade(mark, mark.at < front);
			// the branch has arrived: the project switches on. With reduced motion it is never off
			if (!root.classList.contains('is-moving')) return;
			const on = front >= gap;
			stops[index].classList.toggle('is-on', on);
			stops[index].classList.toggle('is-off', !on);
		});
	}

	// the digits along the line, and the cursor at its end
	function write(probe, d, corner, x, end) {
		probe.setAttribute('d', d);
		const size = main.clientWidth < 700 ? 11 : 14;
		digits.forEach(digit => digit.node.remove());
		digits = [];
		// one digit sits exactly in the corner, and the name reads from there, both ways
		const put = (at, k) => {
			const p = probe.getPointAtLength(at);
			digits.push({ node: glyph(svg, bit(OWNER, k), p.x, p.y, size), at });
		};
		for (let k = Math.floor(corner / (size * ACROSS)); k >= 0; k--) put(corner - k * size * ACROSS, k);
		for (let k = 1; corner + k * size * DOWN < total; k++) put(corner + k * size * DOWN, k);
		if (cursor) cursor.node.remove();
		cursor = { node: shape(svg, 'rect', { class: 'cursor', x: x - size * 0.4, y: end + 4, width: size * 0.8, height: size * 1.15 }) };
	}

	// lit as far as the line has come
	function light(gone) {
		digits.forEach(digit => shade(digit, digit.at <= gone));
		if (cursor) shade(cursor, gone >= total);
	}

	// a hand-drawn swing between two stops, the same on every visit
	const swing = i => (Math.sin(i * 2.4) * 0.5 + Math.cos(i * 1.3) * 0.5);

	function draw() {
		const base = main.getBoundingClientRect();
		const spot = node => {
			const r = node.getBoundingClientRect();
			return [r.left - base.left + r.width / 2, r.top - base.top + r.height / 2];
		};
		// Pacey's branch leaves the line level with its name
		const logo = binary && main.querySelector('.lead .logo');
		if (logo) {
			const dot = logo.closest('.stop').querySelector('.dot');
			const name = logo.getBoundingClientRect();
			dot.style.top = `${name.top + name.height / 2 - logo.closest('.stop').getBoundingClientRect().top - 7}px`;
		}
		const dots = stops.map(stop => spot(stop.querySelector('.dot')));
		const box = heading.getBoundingClientRect();
		const range = document.createRange();
		range.selectNodeContents(heading);
		// digits are taller than the line, so they sit lower to clear the j
		const y0 = box.bottom - base.top + (binary ? 14 : 4);
		const x0 = range.getBoundingClientRect().right - base.left;
		const [x1, y1] = dots[0];
		const room = Math.min(14, x1 - 6);
		// it underlines the heading from right to left, then turns down the lane
		// in binary it runs dead straight: along under the heading, a square corner, then down
		let d = binary
			? `M${x0} ${y0}H${x1}V${y1}`
			: `M${x0} ${y0}C${x0 * 0.7} ${y0 + 5} ${x1 + 60} ${y0 - 3} ${x1 + 16} ${y0}S${x1} ${y0 + 10} ${x1} ${Math.min(y0 + 22, y1)}V${y1}`;
		const ends = [d];
		dots.slice(1).forEach(([x, y], i) => {
			const [px, py] = dots[i];
			const lean = swing(i + 1) * room;
			const third = (y - py) / 3;
			d += binary ? `V${y}` : `C${px + lean} ${py + third} ${x + lean} ${y - third} ${x} ${y}`;
			ends.push(d);
		});
		const probe = path.cloneNode();
		probe.removeAttribute('pathLength');
		lengths = ends.map(end => { probe.setAttribute('d', end); return probe.getTotalLength(); });
		const end = dots[dots.length - 1][1] + TAIL;
		if (binary) d += `V${end}`;
		path.setAttribute('d', d);
		total = lengths[lengths.length - 1] + (binary ? TAIL : 0);
		if (binary) {
			write(probe, d, x0 - x1, x1, end);
			frame();
		}
		points = dots.map(p => p[1]);
		walk();
	}

	// how far the line has come: it keeps to 62% of the way down the window, and has finished by the page's end
	function walk() {
		queued = false;
		if (!root.classList.contains('is-moving')) {
			light(total);
			spread(() => 1);
			return;
		}
		const top = main.getBoundingClientRect().top;
		const left = root.scrollHeight - innerHeight - scrollY;
		const line = innerHeight * (0.62 + 0.38 * Math.max(0, 1 - left / (innerHeight * 0.5)));
		const y = line - top;
		let gone = lengths[0] * Math.min(1, Math.max(0.35, y / points[0]));
		for (let i = 1; i < points.length; i++) {
			if (y <= points[i - 1]) break;
			gone = lengths[i - 1] + (lengths[i] - lengths[i - 1]) * Math.min(1, (y - points[i - 1]) / (points[i] - points[i - 1]));
		}
		if (binary) {
			// past the last project it runs on to the cursor
			const last = points.length - 1;
			if (y > points[last]) gone = Math.min(total, lengths[last] + (y - points[last]));
			light(left <= 1 ? total : gone);
			// a card lights over the 160px of scrolling after the line gets to its dot, and all are lit at the end
			spread(i => left <= 1 ? 1 : (y - points[i]) / 160);
		}
		else path.style.setProperty('--walked', (gone / total).toFixed(5));
		stops.forEach((stop, i) => stop.classList.toggle('is-reached', gone >= lengths[i] - 1));
	}

	const ask = () => { if (!queued) { queued = true; requestAnimationFrame(walk); } };
	addEventListener('scroll', ask, { passive: true });
	// lets a finger's press show on iPhones
	if (binary) addEventListener('touchstart', () => {}, { passive: true });
	new ResizeObserver(draw).observe(main);
	draw();
})();
