(function () {
	'use strict';

	const kit = globalThis.Draft;
	if (typeof document === 'undefined') return;

	const { $ } = kit;
	const still = matchMedia('(prefers-reduced-motion: reduce)');

	// ---------- Connect: the stage is held while the trail strikes one word and brings the next ----------

	function startConnect() {
		const section = $('.connect');
		const word = $('.connect-word');
		const words = $('.connect-words');
		const wide = matchMedia('(min-width: 64rem)');
		// one box per letter, so each can arrive with the line
		const letters = [...word.textContent].map(ch => {
			const node = document.createElement('i');
			node.textContent = ch;
			return node;
		});
		word.textContent = '';
		word.append(...letters);

		const fit = () => {
			if (still.matches || !document.documentElement.classList.contains('is-scrub')) return section.classList.remove('is-pinned');
			section.classList.add('is-pinned');
			const text = [...words.children].reduce((sum, node) => sum + node.offsetHeight, 24);
			const need = wide.matches ? Math.max(text, $('.sign').offsetHeight) : text;
			// the short height, which a phone's sliding toolbar never changes, so the page keeps its length
			const { tall, bar } = kit.view();
			if (need > tall - bar - 32) section.classList.remove('is-pinned');
		};
		fit();
		addEventListener('resize', fit);
		addEventListener('load', fit);
		still.addEventListener('change', fit);
		if (document.fonts) document.fonts.ready.then(fit);
	}

	startConnect();

	// ---------- The colour around the page: Safari's bars and the overscroll take it from the body ----------

	const toneOf = section => section.matches('.opening') ? 'opening'
		: section.matches('.hike') ? 'night'
		: section.matches('.bridge') ? 'bridge'
		: section.matches('.neutral') ? 'neutral'
		: section.matches('.education, .coding, .plate, .pacey') ? 'navy' : 'green';
	const sections = [...document.querySelectorAll('main section')];
	const across = new Set();
	const around = new IntersectionObserver(entries => {
		for (const e of entries) across[e.isIntersecting ? 'add' : 'delete'](e.target);
		// where two overlap, the later one is on top
		const top = sections.filter(section => across.has(section)).pop();
		if (top) document.documentElement.dataset.around = toneOf(top);
	}, { rootMargin: '-50% 0px -50% 0px' });
	for (const section of sections) around.observe(section);
})();
