// Articles, Projects and Playground: the trail through the list. It starts under the heading, passes every
// stop and ends at the oldest one. It grows with the scroll, one to one, and never moves the page.
(() => {
	const root = document.documentElement;
	const main = document.querySelector('main');
	const svg = main.querySelector('.trail');
	const path = svg.querySelector('path');
	const stops = [...main.querySelectorAll('.stop')];
	const heading = main.querySelector('h1');
	let points = [], lengths = [], total = 1, queued = false;

	// a hand-drawn swing between two stops, the same on every visit
	const swing = i => (Math.sin(i * 2.4) * 0.5 + Math.cos(i * 1.3) * 0.5);

	function draw() {
		const base = main.getBoundingClientRect();
		const spot = node => {
			const r = node.getBoundingClientRect();
			return [r.left - base.left + r.width / 2, r.top - base.top + r.height / 2];
		};
		const dots = stops.map(stop => spot(stop.querySelector('.dot')));
		const box = heading.getBoundingClientRect();
		const range = document.createRange();
		range.selectNodeContents(heading);
		const y0 = box.bottom - base.top + 4;
		const x0 = range.getBoundingClientRect().right - base.left;
		const [x1, y1] = dots[0];
		const room = Math.min(14, x1 - 6);
		// it underlines the heading from right to left, then turns down the lane
		let d = `M${x0} ${y0}C${x0 * 0.7} ${y0 + 5} ${x1 + 60} ${y0 - 3} ${x1 + 16} ${y0}S${x1} ${y0 + 10} ${x1} ${Math.min(y0 + 22, y1)}V${y1}`;
		const ends = [d];
		dots.slice(1).forEach(([x, y], i) => {
			const [px, py] = dots[i];
			const lean = swing(i + 1) * room;
			const third = (y - py) / 3;
			d += `C${px + lean} ${py + third} ${x + lean} ${y - third} ${x} ${y}`;
			ends.push(d);
		});
		const probe = path.cloneNode();
		probe.removeAttribute('pathLength');
		lengths = ends.map(end => { probe.setAttribute('d', end); return probe.getTotalLength(); });
		path.setAttribute('d', d);
		total = lengths[lengths.length - 1];
		points = dots.map(p => p[1]);
		walk();
	}

	// how far the line has come: it keeps to 62% of the way down the window, and has finished by the page's end
	function walk() {
		queued = false;
		if (!root.classList.contains('is-moving')) return;
		const top = main.getBoundingClientRect().top;
		const left = root.scrollHeight - innerHeight - scrollY;
		const line = innerHeight * (0.62 + 0.38 * Math.max(0, 1 - left / (innerHeight * 0.5)));
		const y = line - top;
		let gone = lengths[0] * Math.min(1, Math.max(0.35, y / points[0]));
		for (let i = 1; i < points.length; i++) {
			if (y <= points[i - 1]) break;
			gone = lengths[i - 1] + (lengths[i] - lengths[i - 1]) * Math.min(1, (y - points[i - 1]) / (points[i] - points[i - 1]));
		}
		path.style.setProperty('--walked', (gone / total).toFixed(5));
		stops.forEach((stop, i) => stop.classList.toggle('is-reached', gone >= lengths[i] - 1));
	}

	const ask = () => { if (!queued) { queued = true; requestAnimationFrame(walk); } };
	addEventListener('scroll', ask, { passive: true });
	new ResizeObserver(draw).observe(main);
	draw();
})();
