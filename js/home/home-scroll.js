// Everything about where the page is scrolled to. The page moves only when the reader moves it:
// no section may change height once it can be seen, and if one above the reader ever does, the
// reader keeps their place. The browser's own correction is off (overflow-anchor in home.css):
// it pulls on the pinned sections, and the smooth wheel then pulls back.
(() => {
	// Smooth wheel and trackpad scrolling, for a mouse only. On a phone Lenis's touch
	// listeners make every swipe wait for the page's own work, then jump to catch up.
	// A quick lerp: at the default 0.1 the page glides on for most of a second after the wheel stops.
	// naiveDimensions: it reads the page's height afresh each time. Otherwise it goes by an older,
	// shorter page for a quarter of a second after a change, and drags the reader up to its end.
	const lerp = 0.2;
	const lenis = window.Lenis && matchMedia('(pointer: fine)').matches ? new Lenis({ autoRaf: true, anchors: true, lerp, naiveDimensions: true }) : null;
	// every stretch of the page, in order
	const blocks = [...document.querySelectorAll('main > section, main > .tech > *')];
	// the one being read, where it sat on the screen, and the scroll position then
	let seen = null;
	function note() {
		const node = blocks.findLast(n => n.getBoundingClientRect().top <= 0) || blocks[0];
		seen = { node, top: node.getBoundingClientRect().top, y: scrollY };
	}

	// The only way a script may scroll this page. A wheel movement under way carries on from the
	// new place, as Lenis would otherwise drag the page back to where it was heading.
	function to(y) {
		const left = lenis && lenis.isScrolling === 'smooth' ? lenis.targetScroll - lenis.animatedScroll : 0;
		scrollTo({ top: y, behavior: 'instant' });
		if (!lenis) return;
		lenis.stop();
		lenis.start();
		if (Math.abs(left) > 1) lenis.scrollTo(scrollY + left, { programmatic: false, lerp });
	}

	// something above the reader grew or shrank: move by as much, before it is painted
	function keep() {
		// Safari tries other sizes on a page it has put in the background
		if (document.hidden || !seen) return;
		const by = seen.node.getBoundingClientRect().top - (seen.top - (scrollY - seen.y));
		if (Math.abs(by) > 0.5 && scrollY > 0) to(scrollY + by);
		note();
	}
	note();
	// on a scroll too, as a size may have changed in the same frame
	addEventListener('scroll', keep, { passive: true });
	const sized = new ResizeObserver(keep);
	for (const node of blocks) sized.observe(node);

	// A refresh starts from the top (scrollRestoration in index.html). Coming back from another
	// page returns to the same spot: the section, and how far into it.
	const KEY = 'home-place';
	addEventListener('pagehide', () => {
		const i = blocks.findLastIndex(node => node.getBoundingClientRect().top <= 0);
		if (i < 0) return;
		const { top, height } = blocks[i].getBoundingClientRect();
		try {
			sessionStorage.setItem(KEY, JSON.stringify([i, -top / height]));
		} catch {}
	});
	// every script has given its section its height by then
	document.addEventListener('DOMContentLoaded', () => {
		const [visit] = performance.getEntriesByType('navigation');
		if (!visit || visit.type !== 'back_forward') return;
		try {
			const [i, part] = JSON.parse(sessionStorage.getItem(KEY));
			const { top, height } = blocks[i].getBoundingClientRect();
			to(scrollY + top + part * height);
		} catch {}
	});

	globalThis.homeScroll = { to, keep };
})();
