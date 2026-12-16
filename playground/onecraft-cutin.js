// The relic ultimate's cut-in: a Persona-style torn black strip slams across
// the screen with the striker's eyes in it, the skill's name shouted above in
// a big inked comic word over a burst of speed lines. Styles: onecraft-cutin.css.

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// A ragged edge: points along a horizontal edge, wobbling by up to `amp` %.
function tear(amp, top) {
	const pts = [];
	for (let x = 0; x <= 100; x += 3 + Math.random() * 4) {
		const j = Math.random() * amp;
		pts.push(`${Math.min(x, 100).toFixed(1)}% ${(top ? j : 100 - j).toFixed(1)}%`);
	}
	pts.push(top ? '100% 0%' : '100% 100%');
	return top ? pts : pts.reverse();
}
const strip = (amp) => `polygon(${[...tear(amp, true), ...tear(amp, false)].join(', ')})`;

// A censor mosaic standing in for a hidden word: a canvas of ink-gridded
// random blocks, as long as the word. The real text never reaches the DOM or
// the pixels (only its length is used). Call .shuffle() to re-roll the blocks.
// Replaced by the heavy-blur maskedWord below; kept, unused.
export function maskedMosaic(name, colour = '#ffd36a') {
	const len = Math.max(4, Math.min(14, String(name).length));
	const cols = len * 2, rows = 4, PX = 10;
	const cv = document.createElement('canvas');
	cv.width = cols * PX; cv.height = rows * PX;
	cv.className = 'masked-mosaic';
	cv.style.width = `${(len * 0.62).toFixed(2)}em`;
	cv.setAttribute('aria-hidden', 'true');
	const g = cv.getContext('2d');
	const tones = ['#1b140f', '#1b140f', '#3a322b', colour, colour, '#fffaf0'];
	cv.shuffle = () => {
		for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
			g.fillStyle = tones[Math.floor(Math.random() * tones.length)];
			g.fillRect(c * PX, r * PX, PX, PX);
			g.strokeStyle = '#1b140f'; g.lineWidth = 2;
			g.strokeRect(c * PX + 1, r * PX + 1, PX - 2, PX - 2);
		}
		g.strokeStyle = '#1b140f'; g.lineWidth = 6;
		g.strokeRect(3, 3, cv.width - 6, cv.height - 6);
	};
	cv.shuffle();
	return cv;
}

// Which blur treatment hides a cloaked skill name (see onecraft-blur-preview.html):
// 1 plain heavy blur, 2 blur + ink smear streaks, 3 blur + jitter shimmer,
// 4 double-exposure ghost blur, 5 blur behind ink scribble bars.
export const BLUR_VARIANT = 3;

// A hidden word: the real word, blurred past reading (CSS filter; the styled
// word inherits the caller's comic font, colour and ink stroke). Returns an
// element: aria-hidden and unselectable. `variant` overrides BLUR_VARIANT.
export function maskedWord(name, colour = '#ffd36a', variant = BLUR_VARIANT) {
	const text = String(name).toUpperCase();
	const el = document.createElement('span');
	el.className = `masked-word mw-v${variant}`;
	el.setAttribute('aria-hidden', 'true');
	el.style.setProperty('--mw-colour', colour);
	const add = (cls, txt) => { const s = document.createElement('span'); s.className = cls; if (txt) s.textContent = txt; el.append(s); return s; };
	if (variant === 4) add('mw-text mw-ghost', text);
	add('mw-text', text);
	if (variant === 2) for (let i = 0; i < 4; i++) add(`mw-smear mw-smear-${i}`);
	if (variant === 5) for (let i = 0; i < 3; i++) add(`mw-bar mw-bar-${i}`);
	return el;
}

// Plays the cut-in inside root. eyes: a canvas, an image or a data URL (may be
// null: the strip then shows the name only). name: the skill's shout.
// colour: the accent (the relic's glow). masked: show the name as a censor
// mosaic instead (a cloaked relic's skill stays secret). Resolves when it has cleared away.
export function playCutIn({ root, eyes = null, name = '', colour = '#ffd36a', masked = false } = {}) {
	if (!root) return Promise.resolve();
	const el = document.createElement('div');
	el.className = 'cutin';
	el.style.setProperty('--cutin-colour', colour);
	el.setAttribute('aria-hidden', 'true');
	const rays = document.createElement('div');
	rays.className = 'cutin-rays';
	const band = document.createElement('div');
	band.className = 'cutin-band';
	const paper = document.createElement('div');
	paper.className = 'cutin-paper';
	paper.style.clipPath = strip(9);
	const ink = document.createElement('div');
	ink.className = 'cutin-ink';
	ink.style.clipPath = strip(6);
	const view = document.createElement('div');
	view.className = 'cutin-eyes';
	if (eyes instanceof Node) { eyes.classList.add('cutin-eyes-img'); view.append(eyes); }
	else if (typeof eyes === 'string' && eyes) { const img = new Image(); img.src = eyes; img.className = 'cutin-eyes-img'; view.append(img); }
	ink.append(view);
	const word = document.createElement('div');
	word.className = 'cutin-word';
	let shuffle = null;
	if (masked) {
		word.append(maskedWord(name, colour));
	} else word.textContent = String(name).toUpperCase();
	band.append(paper, ink);
	el.append(rays, band, word);
	root.append(el);

	const done = (resolve) => { clearInterval(shuffle); el.remove(); resolve(); };
	if (reduced()) {
		// No slamming: a short fade in and out.
		return new Promise((resolve) => {
			const a = el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 1000, easing: 'linear' });
			a.onfinish = () => done(resolve);
			a.oncancel = () => done(resolve);
		});
	}
	// In 0.15 s, hold 1.4 s drifting (long enough to read the eyes), out 0.2 s.
	const IN = 150, HOLD = 1400, OUT = 200, total = IN + HOLD + OUT;
	const at = (ms) => ms / total;
	const tilt = -7;
	const slide = (from, mid, to) => [
		{ transform: `translateX(${from}%) rotate(${tilt}deg)`, opacity: 1, offset: 0, easing: 'cubic-bezier(.1,.9,.2,1)' },
		{ transform: `translateX(0%) rotate(${tilt}deg)`, offset: at(IN) },
		{ transform: `translateX(${mid}%) rotate(${tilt}deg)`, offset: at(IN + HOLD) },
		{ transform: `translateX(${to}%) rotate(${tilt}deg)`, opacity: 1, offset: 1 },
	];
	const opts = { duration: total, fill: 'both' };
	const anims = [
		band.animate(slide(-120, 3, 120), opts),
		// The word comes in a hair later, from the other side, and stamps.
		word.animate([
			{ transform: 'translate(120%, 0) rotate(-9deg) scale(1.6)', opacity: 0, offset: 0 },
			{ transform: 'translate(0, 0) rotate(-9deg) scale(1.15)', opacity: 1, offset: at(IN + 60), easing: 'ease-out' },
			{ transform: 'translate(-2%, 0) rotate(-9deg) scale(1)', opacity: 1, offset: at(IN + 140) },
			{ transform: 'translate(-6%, 0) rotate(-9deg) scale(1.04)', opacity: 1, offset: at(IN + HOLD) },
			{ transform: 'translate(-130%, 0) rotate(-9deg) scale(1.04)', opacity: 1, offset: 1 },
		], opts),
		rays.animate([{ opacity: 0, transform: 'scale(0.6) rotate(0deg)' }, { opacity: 1, transform: 'scale(1) rotate(2deg)', offset: at(IN) }, { opacity: 1, transform: 'scale(1.08) rotate(6deg)', offset: at(IN + HOLD) }, { opacity: 0, transform: 'scale(1.2) rotate(8deg)' }], opts),
		// The eyes drift against the strip's slide, a slow push in.
		view.animate([{ transform: 'scale(1.0) translateX(0)' }, { transform: 'scale(1.1) translateX(-2%)' }], { duration: total, fill: 'both' }),
		// A white flash as it slams.
		el.animate([{ backgroundColor: 'rgb(255 255 255 / 0.55)', offset: 0 }, { backgroundColor: 'rgb(255 255 255 / 0)', offset: at(IN + 60) }, { backgroundColor: 'rgb(255 255 255 / 0)' }], { duration: total, fill: 'both' }),
	];
	return new Promise((resolve) => {
		const stop = () => done(resolve);
		anims[0].onfinish = stop;
		anims[0].oncancel = stop;
	});
}
