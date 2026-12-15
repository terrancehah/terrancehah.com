// OneCraft — app shell: screens, the drawing sheet, forge, empower,
// showcase, arena and armory. Shape maths lives in onecraft-shape.js,
// rules in onecraft-rules.js, and three.js only in onecraft-3d.js
// (loaded lazily so the 2D game still works if WebGL or the CDN is missing).

import { TYPES, readWeapon, mirrorOutline, closeStroke, rate, dist, physicalStats, pxPerMFor, partBands, clampBands, partAt, partOf, seamLine, seamPaths, partMask } from './onecraft-shape.js';
import {
	MATERIALS, ASPECTS, PART_ASPECTS, pureOf, pureText, weaponStats, BLOCK, DEFAULT_COLOURS, TRAITS, TRAIT_BLURB, LIQUIDS, RARITY, MAX_REQUENCH, ODDITY_BONUSES, BLESSINGS, WIELDERS, STRENGTH,
	rollQuench, quenchOdds, offerBlessings, offerBlessers, BLESSERS, rollOddityBonus, randomName, dailyPrompt, weaponFromOutline, presetWeapon,
	createFight, stepFight, describeEvent, describe, traitFx, fightSummary, pick, liquidFor, CROSS, crossFor,
} from './onecraft-rules.js';
import { PRESETS, PRESET_GRIP, SHEET, swordOutline } from './onecraft-presets.js';
import { drawOutline, outlinePath, drawCard, shareCanvas } from './onecraft-card.js';
import * as sfx from './onecraft-audio.js';
import { ODDITIES, matchOddity, oddityScores } from './onecraft-oddities.js';

const $ = (name) => document.querySelector(`[data-bind="${name}"]`);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');
const pct = (x) => `${Math.round(x * 100)}%`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const RING_R = 34;
const C = { ink: '#1B140F', red: '#C8442A', blue: '#2F4BA0', muted: '#5E5245', sheet: '#F8F0DE' };

// ------------------------------------------------------------ storage ---

const STORE_KEY = 'oneCraft.v1';
// The game's earlier name: saves from then carry over the first time.
const OLD_STORE_KEY = 'infinityCraft.v1';
const store = {
	data: { weapons: [], introSeen: false, wins: 0, losses: 0 },
	// Set when a save exists but couldn't be read: then saving is held back,
	// so a bad read never overwrites the armory with an empty one.
	unreadable: false,
	load() {
		let text = null;
		try {
			text = localStorage.getItem(STORE_KEY) || localStorage.getItem(OLD_STORE_KEY);
			const raw = JSON.parse(text || 'null');
			if (raw && Array.isArray(raw.weapons)) this.data = { ...this.data, ...raw };
			else if (text) throw new Error('unexpected save');
		} catch (err) {
			// Corrupt or blocked storage: keep a copy of whatever was there
			// before anything new is written.
			console.warn('OneCraft: save could not be read', err);
			try { if (text) localStorage.setItem(`${STORE_KEY}.backup-${Date.now()}`, text); } catch { this.unreadable = true; }
		}
		// Ask the browser to keep this site's storage rather than clear it
		// when space is short (Chrome, Firefox and Safari honour it).
		navigator.storage?.persist?.().catch(() => {});
	},
	save() {
		if (this.unreadable) return;
		try {
			localStorage.setItem(STORE_KEY, JSON.stringify(this.data));
		} catch { /* private mode or full: play on without saving */ }
	},
};

const roundPts = (pts) => pts.map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }));

// Saved record → weapon with fresh analysis and stats.
function hydrate(rec) {
	const w = weaponFromOutline(rec.outline, rec.grip, rec);
	return { ...rec, stats: w.stats, analysis: w.analysis, pxPerM: w.pxPerM };
}

// ------------------------------------------------------------- 3D ---

let stage = null;
let forgeView = null;
let showcaseView = null;
let arenaView = null;
let carouselView = null;
let quenchView = null; // the smithy, made when the quench step first opens
let blessView = null; // the plinth where blessers perform
let readShownFor = null, readBubbleTimer = 0; // the read scene's current drawing
let readReveal = () => {}; // shows the verdict in the page, once he's said it

// A full-page barn-door wipe: two inked wooden doors slam shut (a thud),
// then the next page is put behind them (then()) and they swing open.
function barnDoors(then) {
	const wrap = document.createElement('div');
	wrap.className = 'barn-doors';
	wrap.innerHTML = '<span class="barn-door is-left"></span><span class="barn-door is-right"></span>';
	document.body.appendChild(wrap);
	const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
	requestAnimationFrame(() => wrap.classList.add('is-shut'));
	setTimeout(() => {
		sfx.play('thud', { volume: 0.7, rate: 0.8 });
		then();
		setTimeout(() => {
			wrap.classList.remove('is-shut');
			wrap.classList.add('is-open');
			setTimeout(() => wrap.remove(), 800);
		}, calm ? 50 : 450);
	}, calm ? 50 : 520);
}
let mod3d = null;
let preloadRigs = null; // fetches the rigged fighters (about 1.8 MB) when they'll be needed
const threeReady = import('./onecraft-3d.js')
	.then((mod) => {
		stage = new mod.Stage();
		forgeView = new mod.WeaponView({ onPartTap: (part, at) => { selectPart(part); showPartTip(part, at); } });
		showcaseView = new mod.WeaponView({ ambient: true, pedestal: true });
		arenaView = new mod.ArenaView();
		arenaView.onSound = arenaSound;
		carouselView = new mod.CarouselView({ onSwipe: (d) => turnCarousel(d) });
		preloadRigs = mod.preloadRigs;
		mod3d = mod;
		return true;
	})
	.catch((err) => {
		console.warn('OneCraft: 3D unavailable', err);
		return false;
	});

async function mount3d(container, view, setup, fallbackEl) {
	const ok = await threeReady;
	if (fallbackEl) fallbackEl.hidden = ok;
	if (!ok) return false;
	try {
		stage.mount(container, view);
		setup?.();
		return true;
	} catch (err) {
		console.warn(err);
		if (fallbackEl) fallbackEl.hidden = false;
		return false;
	}
}

// ------------------------------------------------------------ screens ---

const TAB_SCREENS = ['home', 'armory', 'duels', 'smith'];
let current = 'home';

function show(name) {
	if (current === 'arena' && name !== 'arena') stopFight();
	// The crowd only murmurs while you're in the arena.
	if (name !== 'arena') sfx.stop('crowd-ambience');
	// Music: a calm tune in the forge hall, the battle theme in the arena,
	// none elsewhere (the result screen plays its own short fanfare).
	sfx.music(name === 'home' ? 'music-hall' : name === 'arena' ? 'music-battle' : null, { volume: name === 'home' ? 0.16 : 0.2 });
	current = name;
	for (const s of document.querySelectorAll('.screen')) s.hidden = s.dataset.screen !== name;
	const tabs = $('tabs');
	tabs.hidden = !TAB_SCREENS.includes(name);
	for (const b of tabs.querySelectorAll('button')) {
		if (b.dataset.tab === name) b.setAttribute('aria-current', 'page');
		else b.removeAttribute('aria-current');
	}
	if (stage && !['home', 'read', 'forge', 'arena', 'showcase', 'empower', 'fighter'].includes(name)) stage.unmount();
	document.querySelector(`[data-screen="${name}"]`).scrollTop = 0;
	window.scrollTo(0, 0); // on phones the page itself scrolls
	({ home: renderHome, armory: renderArmory, duels: renderDuels, smith: renderSmith, draw: enterDraw }[name])?.();
}

// --------------------------------------------------------------- home ---

function latestWeapon() {
	const w = store.data.weapons;
	return w.length ? w[w.length - 1] : null;
}

const metaLine = (w) => `${TYPES[w.type].label}${w.trait ? ' · ' + TRAITS[w.trait].label : ''}${WIELDERS[w.wielder] ? ' · ' + WIELDERS[w.wielder].role : ''}`;

function renderHome() {
	sfx.music('music-hall', { volume: 0.16 }); // also on first load, not only on return
	const weapons = [...store.data.weapons].reverse();
	// The hall is made once the 3D module is in.
	threeReady.then((ok) => {
		if (current !== 'home') return;
		if (!ok) { $('hall-fallback').hidden = false; return; }
		const hall = ensureHallView();
		hall.endRead(); // back to work after reading a drawing
		readShownFor = null;
		mount3d($('hall-stage'), hall, () => current === 'home' && hallView.setWeapons(weapons.map(hydrate)), $('hall-fallback'));
	});
}

let hallView = null;
function ensureHallView() {
	if (!hallView && mod3d) {
		hallView = new mod3d.HallView();
		// The smith's hammer rings on the anvil, softly, while you're home.
		hallView.onStrike = () => { if (current === 'home') sfx.play('anvil', { volume: 0.28, rate: 1.15, detune: 0.05 }); };
		// A hiss as the work goes in the tub; a clatter as he jolts awake.
		hallView.onSound = (kind) => {
			if (current !== 'home') return;
			if (kind === 'quench') sfx.play('slice', { volume: 0.3, rate: 0.45 });
			else if (kind === 'wake') { sfx.play('clash', { volume: 0.4, rate: 1.3 }); sfx.play('thud', { volume: 0.5, delay: 0.35 }); }
		};
	}
	sfx.preload(['anvil', 'slice', 'clash', 'thud']);
	return hallView;
}

// --------------------------------------------------------------- draw ---

const sheetEl = $('sheet');
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const ringEl = $('ring');
const draw = {
	w: 0, h: 0, stroke: [], drawing: false, outline: null, result: null,
	ring: { x: 0, y: 0, r: RING_R }, ringPlaced: false, mirror: false,
	lastT: 0, width: 8, guessAt: 0, ghost: null,
};

function resizeSheet() {
	const r = sheetEl.getBoundingClientRect();
	if (!r.width || !r.height) return;
	const dpr = Math.min(3, devicePixelRatio || 1);
	canvas.width = Math.round(r.width * dpr);
	canvas.height = Math.round(r.height * dpr);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	draw.w = r.width;
	draw.h = r.height;
	if (!draw.ringPlaced) {
		const m = presetMap();
		draw.ring.x = m.x(PRESET_GRIP.x);
		draw.ring.y = m.y(PRESET_GRIP.y);
	}
	draw.ring.x = Math.min(draw.w - 20, Math.max(20, draw.ring.x));
	draw.ring.y = Math.min(draw.h - 20, Math.max(20, draw.ring.y));
	placeRing();
	renderSheet();
}
new ResizeObserver(resizeSheet).observe(sheetEl);

// Preset sheet (390 × 620) → this device's sheet.
function presetMap() {
	const s = Math.min(draw.w / SHEET.w, draw.h / SHEET.h);
	const ox = (draw.w - SHEET.w * s) / 2, oy = (draw.h - SHEET.h * s) / 2;
	return { s, x: (x) => ox + x * s, y: (y) => oy + y * s };
}

function placeRing() {
	ringEl.style.left = `${draw.ring.x}px`;
	ringEl.style.top = `${draw.ring.y}px`;
}

function enterDraw() {
	draw.mirror = $('mirror').checked;
	$('fold').hidden = !draw.mirror;
	requestAnimationFrame(resizeSheet);
	if (!store.data.introSeen) startIntro();
}

function resetStroke() {
	draw.stroke = [];
	draw.outline = null;
	draw.result = null;
	draw.liveAxis = null;
	$('guess').textContent = '';
	$('live-dots').hidden = true;
	$('hint').hidden = true;
	ringEl.classList.remove('is-missed');
	document.querySelector('[data-action="read"]').disabled = true;
	renderSheet();
}

function strokeSegment(a, b, w, colour = C.ink, alpha = 1) {
	ctx.globalAlpha = alpha;
	ctx.strokeStyle = colour;
	ctx.lineWidth = w;
	ctx.lineCap = ctx.lineJoin = 'round';
	ctx.beginPath();
	ctx.moveTo(a.x, a.y);
	ctx.lineTo(b.x, b.y);
	ctx.stroke();
	ctx.globalAlpha = 1;
}

const mirrorPt = (p) => ({ x: draw.w - p.x, y: p.y, w: p.w });

function renderSheet() {
	if (!draw.w) return;
	ctx.clearRect(0, 0, draw.w, draw.h);
	// Faint ruled paper.
	ctx.strokeStyle = 'rgba(94, 82, 69, 0.12)';
	ctx.lineWidth = 1;
	for (let y = 36; y < draw.h; y += 30) {
		ctx.beginPath();
		ctx.moveTo(10, y);
		ctx.lineTo(draw.w - 10, y);
		ctx.stroke();
	}
	drawHand();
	if (draw.ghost) renderGhost();
	// Sealed outline: hatch the inside, then draw the closing seam.
	if (draw.outline && draw.result && !draw.result.error) {
		ctx.save();
		ctx.beginPath();
		draw.outline.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
		ctx.closePath();
		ctx.clip();
		ctx.strokeStyle = 'rgba(94, 82, 69, 0.35)';
		ctx.lineWidth = 1.5;
		for (let x = -draw.h; x < draw.w; x += 9) {
			ctx.beginPath();
			ctx.moveTo(x, draw.h);
			ctx.lineTo(x + draw.h, 0);
			ctx.stroke();
		}
		ctx.restore();
	}
	const s = draw.stroke;
	for (let i = 1; i < s.length; i++) {
		strokeSegment(s[i - 1], s[i], s[i].w);
		if (draw.mirror) strokeSegment(mirrorPt(s[i - 1]), mirrorPt(s[i]), s[i].w);
	}
	if (draw.outline && !draw.mirror && s.length > 2) {
		// The auto-sealed gap, as a thinner stitch.
		ctx.setLineDash([6, 6]);
		strokeSegment(s[s.length - 1], s[0], 4);
		ctx.setLineDash([]);
	}
}

// A faint sketched fist behind the hand ring, gripping the handle, so it's
// clear how the weapon will be held. It turns to follow the weapon's axis.
// Drawn in a frame where the handle runs straight up through (0, 0).
const HAND = {
	body: new Path2D('M -16 -24 L 14 -24 Q 24 -24 24 -12 L 24 16 Q 24 26 12 26 L -16 26 Z'),
	fingers: new Path2D('M -16 -24 C -28 -24 -28 -12 -16 -12 C -28 -12 -28 0 -16 0 C -28 0 -28 12 -16 12 C -28 12 -28 26 -16 26'),
	creases: new Path2D('M -16 -12 L 4 -12 M -16 0 L 6 0 M -16 12 L 4 12'),
	thumb: new Path2D('M 18 -22 C 12 -36 -12 -36 -20 -26'),
	wrist: new Path2D('M 24 -8 L 46 4 M 21 23 L 42 33'),
};
// A clenched fist (OpenClipart, CC0), drawn faintly behind the hand ring
// with the handle running through its curled fingers. FIST.at is where the
// handle passes, in the image's own pixels. The sketch below is the
// fallback while the image loads.
const FIST = { img: new Image(), w: 535, h: 362, at: { x: 337, y: 185 }, ready: false };
FIST.img.onload = () => { FIST.ready = true; if (current === 'draw') renderSheet(); };
FIST.img.src = 'onecraft-hand.svg';

function drawHand() {
	const ax = draw.result?.analysis?.axis || draw.liveAxis;
	const angle = ax ? Math.atan2(ax.x, -ax.y) : 0;
	ctx.save();
	ctx.translate(draw.ring.x, draw.ring.y);
	ctx.rotate(angle);
	if (FIST.ready) {
		// About two and a half ring-widths tall: a hand that fits the ring.
		const k = (draw.ring.r * 2.6) / FIST.h;
		ctx.globalAlpha = 0.32;
		ctx.drawImage(FIST.img, -FIST.at.x * k, -FIST.at.y * k, FIST.w * k, FIST.h * k);
		ctx.restore();
		return;
	}
	ctx.scale(1.3, 1.3);
	ctx.lineJoin = ctx.lineCap = 'round';
	ctx.fillStyle = 'rgba(243, 220, 192, 0.55)';
	ctx.fill(HAND.body);
	ctx.fill(HAND.fingers);
	ctx.strokeStyle = 'rgba(27, 20, 15, 0.42)';
	ctx.lineWidth = 2;
	for (const k of ['body', 'fingers', 'thumb', 'wrist']) ctx.stroke(HAND[k]);
	ctx.lineWidth = 1.4;
	ctx.stroke(HAND.creases);
	ctx.restore();
}

function toSheet(e) {
	const r = canvas.getBoundingClientRect();
	return { x: e.clientX - r.left, y: e.clientY - r.top, t: e.timeStamp };
}

function addPoint(p) {
	const s = draw.stroke;
	const last = s[s.length - 1];
	if (last && dist(last, p) < 1.5) return;
	// Thicker when you move slowly.
	if (last) {
		const v = dist(last, p) / Math.max(1, p.t - draw.lastT);
		const target = Math.max(3.5, Math.min(10.5, 10.5 - v * 4.5));
		draw.width = draw.width * 0.75 + target * 0.25;
	}
	p.w = draw.width;
	draw.lastT = p.t;
	s.push(p);
	if (last) {
		strokeSegment(last, p, p.w);
		if (draw.mirror) strokeSegment(mirrorPt(last), mirrorPt(p), p.w);
	}
}

canvas.addEventListener('pointerdown', (e) => {
	if (!e.isPrimary || e.button > 0) return;
	e.preventDefault();
	stopIntro();
	toggleInfo(false);
	canvas.setPointerCapture(e.pointerId);
	resetStroke();
	draw.drawing = true;
	draw.width = 8;
	draw.lastT = e.timeStamp;
	addPoint(toSheet(e));
});

canvas.addEventListener('pointermove', (e) => {
	if (!draw.drawing) return;
	const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
	for (const ce of events.length ? events : [e]) addPoint(toSheet(ce));
	if (e.timeStamp - draw.guessAt > 140) {
		draw.guessAt = e.timeStamp;
		liveGuess();
	}
});

const endStroke = (e) => {
	if (!draw.drawing) return;
	draw.drawing = false;
	canvas.releasePointerCapture?.(e.pointerId);
	finishStroke();
};
canvas.addEventListener('pointerup', endStroke);
canvas.addEventListener('pointercancel', endStroke);

const maxGap = () => Math.max(48, Math.min(draw.w, draw.h) * 0.2);
const sheetScale = () => pxPerMFor({ h: draw.h });

function dots(el, n) {
	el.innerHTML = Array.from({ length: 5 }, (_, i) => `<b class="${i < n ? 'on' : ''}"></b>`).join('');
}

function showDots(r) {
	const st = physicalStats(r.analysis, r.type, 'iron', sheetScale());
	$('live-dots').hidden = false;
	dots($('dot-weight'), rate(st.mass, 0.5, 8));
	dots($('dot-reach'), rate(st.reach, 0.4, 1.6));
}

function liveGuess() {
	if (draw.stroke.length < 20) return;
	const outline = draw.mirror ? mirrorOutline(draw.stroke, draw.w / 2) : draw.stroke;
	const r = readWeapon(outline, draw.ring, { mirror: draw.mirror });
	if (r.error) {
		$('guess').textContent = r.error === 'grip' ? 'through the hand…' : 'hmm…';
		return;
	}
	draw.liveAxis = r.analysis.axis;
	const s = draw.stroke;
	const sure = draw.mirror || dist(s[0], s[s.length - 1]) < maxGap();
	// The type is only told on the next screen; here, just whether it closes.
	$('guess').textContent = sure ? '' : 'hmm…';
	showDots(r);
}

function hint(text, actions) {
	$('hint-text').textContent = text;
	const row = $('hint-actions');
	row.innerHTML = '';
	for (const [label, fn, primary] of actions) {
		const b = document.createElement('button');
		b.className = `btn btn-small${primary ? ' btn-primary' : ''}`;
		b.textContent = label;
		b.addEventListener('click', fn);
		row.appendChild(b);
	}
	$('hint').hidden = false;
}

const redrawAction = ['Redraw', () => resetStroke(), true];

function finishStroke() {
	const s = draw.stroke;
	if (s.length < 8) {
		resetStroke();
		hint('Keep going! One stroke, all the way round the outline.', [redrawAction]);
		return;
	}
	const outline = draw.mirror ? mirrorOutline(s, draw.w / 2) : closeStroke(s, maxGap());
	if (!outline) {
		draw.outline = null;
		hint('So close! Finish near where you started so the smith can seal it.', [redrawAction]);
		$('guess').textContent = 'almost…';
		return;
	}
	draw.outline = outline;
	evaluate();
}

function evaluate() {
	if (!draw.outline) return;
	const r = readWeapon(draw.outline, draw.ring, { mirror: draw.mirror });
	draw.result = r;
	document.querySelector('[data-action="read"]').disabled = !!r.error;
	ringEl.classList.toggle('is-missed', r.error === 'grip');
	if (r.error === 'grip') {
		hint("The hand can't reach it! Draw through the dashed ring.", [redrawAction]);
	} else if (r.error === 'tangled') {
		hint('Too tangled for the anvil. Try a cleaner outline with fewer crossings.', [redrawAction]);
	} else if (r.error) {
		hint('A bit small to hold. Draw it bigger!', [redrawAction]);
	} else {
		$('hint').hidden = true;
		$('guess').textContent = '';
		showDots(r);
	}
	renderSheet();
}

// The hand ring stays where it is: the stroke has to pass through it.

$('mirror').addEventListener('change', (e) => {
	draw.mirror = e.target.checked;
	$('fold').hidden = !draw.mirror;
	if (draw.mirror) {
		draw.ring.x = draw.w / 2;
		placeRing();
	}
	resetStroke();
});

function toggleInfo(force) {
	const panel = $('draw-info');
	const open = force ?? panel.hidden;
	panel.hidden = !open;
	document.querySelector('.info-btn').setAttribute('aria-expanded', String(open));
	if (open) stopIntro();
}

// First-run intro: a ghost brush traces a sword, with numbered tips.
let ghostRaf = 0;
function startIntro() {
	$('intro').hidden = false;
	const m = presetMap();
	const pts = swordOutline().map((p) => ({ x: m.x(p.x), y: m.y(p.y) }));
	draw.ghost = { pts, t0: performance.now(), progress: reducedMotion() ? 1 : 0 };
	const tick = (now) => {
		if (!draw.ghost) return;
		if (!reducedMotion()) draw.ghost.progress = ((now - draw.ghost.t0) / 3200) % 1.35;
		renderSheet();
		if (!reducedMotion()) ghostRaf = requestAnimationFrame(tick);
	};
	cancelAnimationFrame(ghostRaf);
	ghostRaf = requestAnimationFrame(tick);
}

function renderGhost() {
	const g = draw.ghost;
	const n = Math.floor(Math.min(1, g.progress) * g.pts.length);
	ctx.save();
	ctx.globalAlpha = 0.32;
	ctx.strokeStyle = C.blue;
	ctx.lineWidth = 6;
	ctx.lineCap = ctx.lineJoin = 'round';
	ctx.beginPath();
	for (let i = 0; i <= n && i < g.pts.length; i++) (i ? ctx.lineTo(g.pts[i].x, g.pts[i].y) : ctx.moveTo(g.pts[i].x, g.pts[i].y));
	if (g.progress >= 1) ctx.closePath();
	ctx.stroke();
	const tip = g.pts[Math.min(n, g.pts.length - 1)];
	ctx.globalAlpha = 0.7;
	ctx.fillStyle = C.blue;
	ctx.beginPath();
	ctx.arc(tip.x, tip.y, 7, 0, Math.PI * 2);
	ctx.fill();
	ctx.restore();
}

function stopIntro() {
	if (!draw.ghost && $('intro').hidden) return;
	draw.ghost = null;
	cancelAnimationFrame(ghostRaf);
	$('intro').hidden = true;
	store.data.introSeen = true;
	store.save();
	renderSheet();
}

// --------------------------------------------------------------- read ---

let draft = null;

function goRead() {
	const r = draw.result;
	if (!r || r.error) return;
	draft = {
		id: null,
		outline: roundPts(draw.outline),
		grip: r.grip,
		ring: { ...draw.ring },
		mirror: draw.mirror,
		sheet: { w: Math.round(draw.w), h: Math.round(draw.h) },
		ranked: r.ranked,
		type: r.type,
		colours: { ...DEFAULT_COLOURS },
		trait: null, strength: null, rarity: 'common', bonus: null, liquid: null, quenches: 0, used: {}, bands: null,
		blessing: null, blesser: null, offers: null, wielder: null, step: 'quench',
		name: '', customName: false, wins: 0, losses: 0,
	};
	benchLiquid = null;
	if (draft.type === 'oddity') draft.bonus = rollOddityBonus();
	// A named oddity, drawn closely enough: it comes ready-made.
	const oddKey = matchOddity(draw.outline);
	// For tuning: how close this drawing came to each oddity (see the console).
	try { console.info('OneCraft oddity check', oddKey, oddityScores(draw.outline)); } catch { /* never block the read */ }
	if (oddKey) makeOddity(oddKey);
	refreshDraft();
	renderRead();
	show('read');
	if (!draft.oddity) askModel(draft);
}

// The draft becomes the oddity itself: its true shape, kit, power and
// blessing, all fixed. No forge or empower choices.
function makeOddity(key) {
	const o = ODDITIES[key];
	Object.assign(draft, {
		oddity: key, name: o.name, customName: true,
		outline: o.outline.map((q) => ({ ...q })), grip: { x: 196, y: 495 }, ring: { x: 196, y: 495, r: RING_R },
		mirror: false, sheet: { ...SHEET }, ranked: null,
		...o.weapon, colours: { ...o.weapon.colours }, bonus: null, step: 'blessing', quenches: 0, used: {},
	});
}

// The weapon type from the drawing, by an OpenAI vision model behind
// /api/onecraft-classify. The shape rules' guess shows until it answers.
async function askModel(d) {
	const cv = document.createElement('canvas');
	cv.width = 256;
	cv.height = 256;
	const c = cv.getContext('2d');
	c.fillStyle = '#ffffff';
	c.fillRect(0, 0, 256, 256);
	drawOutline(c, d.outline, { x: 12, y: 12, w: 232, h: 232 }, { line: 5 });
	try {
		const res = await fetch('/api/onecraft-classify', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ image: cv.toDataURL('image/png') }),
		});
		const { type } = await res.json();
		if (draft !== d || !TYPES[type] || type === d.type) return;
		d.type = type;
		d.bonus = type === 'oddity' ? rollOddityBonus() : null;
		refreshDraft();
		if (current === 'read') renderRead();
	} catch { /* no answer: keep the shape rules' reading */ }
}

function refreshDraft() {
	const w = weaponFromOutline(draft.outline, draft.grip, draft);
	draft.stats = w.stats;
	draft.analysis = w.analysis;
	draft.pxPerM = w.pxPerM;
}

function renderRead() {
	const label = TYPES[draft.type].label;
	const named = ODDITIES[draft.oddity];
	// Nothing gives the verdict away before the smith says it: the title,
	// the note and the button wait for his shout.
	const reveal = {
		type: named ? `the ${named.name}` : `${article(label)} ${label}`,
		go: null, note: null,
	};
	$('read-lead').textContent = 'What could it be…?';
	$('read-type').textContent = '';
	// An oddity skips the forge and empower: it's ready to take.
	// Found again: the discovery still plays, but it leads to the armory.
	const owned = named && ownedRelic(draft.oddity);
	reveal.go = owned ? 'To your armory →' : named ? 'Take it →' : 'Forge it →';
	$('read-go').textContent = 'The smith is thinking…';
	$('read-go').disabled = true;
	const cv = $('read-canvas');
	const c = cv.getContext('2d');
	c.clearRect(0, 0, cv.width, cv.height);
	drawOutline(c, draft.outline, { x: 20, y: 20, w: cv.width - 40, h: cv.height - 40 }, { line: 8, grip: draft.grip });
	const odd = draft.type === 'oddity' || !!named;
	const sheet = $('read-stage').closest('.read-sheet');
	// A relic's discovery: the seal waits for the reveal, then slams down.
	sheet.classList.remove('is-relic-found');
	$('read-seal').hidden = !odd || !!named;
	// The smith's verdict, on the 3D read screen.
	const verdict = named ? `This is the ${named.name}!` : odd ? 'What on earth…?!' : `It could be ${article(label.toLowerCase())} ${label.toLowerCase()}!`;
	// The forge hall: the smith holds the drawing up over his head, then the
	// verdict in a speech bubble (page text, so it's never cut off).
	const bubble = $('read-bubble');
	bubble.textContent = verdict;
	threeReady.then((ok) => {
		if (!ok || current !== 'read') return;
		const hall = ensureHallView();
		mount3d($('read-stage'), hall, () => {
			$('read-stage').closest('.read-sheet').classList.add('has-3d');
			if (readShownFor === draft) { readReveal(); return; } // already told: show it at once
			readShownFor = draft;
			sheet.classList.remove('is-beholding');
			bubble.hidden = true;
			const shout = () => {
				if (current !== 'read' || !bubble.hidden) return;
				bubble.hidden = false; bubble.classList.remove('is-on'); void bubble.offsetWidth; bubble.classList.add('is-on');
				readReveal();
			};
			// The smith's story tells us its beats (see HallView.read).
			hall.onReadBeat = (beat) => {
				if (current !== 'read' || readShownFor !== draft) return;
				if (beat === 'eureka') sfx.play('clash', { volume: 0.35, rate: 1.7 });
				else if (beat === 'shout') shout();
				else if (beat === 'spotlight') {
					// The discovery: the seal slams down, the crowd roars.
					$('read-seal').hidden = false;
					sheet.classList.add('is-relic-found');
					sfx.play('crowd-roar', { volume: 0.7 });
				} else if (beat === 'smithing') {
					// Hammering in the dark, then the hiss of the quench.
					[0, 0.55, 1.1, 1.65, 2.2].forEach((d, i) => sfx.play('anvil', { volume: 0.5, rate: 0.85 + (i % 2) * 0.1, delay: d }));
					sfx.play('sizzle', { volume: 0.6, delay: 2.6 });
				} else if (beat === 'behold') {
					// Barn doors swing shut over the whole page, then open on the
					// weapon's page (or the armory, if it's already owned).
					barnDoors(() => { if (current === 'read' && readShownFor === draft) actions.forge(); });
				}
			};
			hall.read(cv, { relic: !!named });
			// If the smith isn't there to tell us, shout anyway.
			clearTimeout(readBubbleTimer);
			readBubbleTimer = setTimeout(shout, 6000);
		});
	});
	reveal.note = owned
		? 'already yours: one of a kind, it waits in your armory'
		: named
		? 'a legend, forged and ready'
		: odd
		? `never seen anything like it. bonus: ${ODDITY_BONUSES[draft.bonus]?.label.toLowerCase() || 'a surprise'}!`
		: TYPES[draft.type].style.toLowerCase(); // numbers stay hidden until it's finished
	$('read-note').textContent = '';
	readReveal = () => {
		$('read-lead').textContent = named ? "It's" : 'It could be';
		$('read-type').textContent = reveal.type;
		$('read-note').textContent = reveal.note;
		$('read-go').textContent = reveal.go;
		$('read-go').disabled = false;
	};
	// Without 3D there's no smith to wait for.
	threeReady.then((ok) => { if (!ok && current === 'read') readReveal(); });
}

// -------------------------------------------------------------- forge ---

let activePart = 'head';

// What a material does in each part, in words: only that part's two aspects.
const dotsFor = (n) => '●'.repeat(Math.max(0, Math.min(5, n))) + '○'.repeat(Math.max(0, 5 - n));
const PART_ROLE = Object.fromEntries(Object.entries(PART_ASPECTS).map(([part, aspects]) => [
	part,
	(m) => `${aspects.map((k) => `${ASPECTS[k].label.toLowerCase()} ${dotsFor(m.rating[k])}`).join(', ')}, weight ×${m.density.toFixed(2)}`,
]));

// A pure build found: a big card over the screen for a moment, which then
// shrinks into the line it leaves in the material note.
let discoveryTimer = 0;
function showDiscovery(key) {
	const pop = $('discovery');
	const m = MATERIALS[key];
	pop.style.setProperty('--mat', m.base);
	pop.innerHTML = `<span class="discovery-icon">${materialIcon(key)}</span><span class="pure-found">Discovered!</span><span class="discovery-text">${pureLine(key)}</span>`;
	pop.hidden = false;
	pop.getAnimations().forEach((a) => a.cancel());
	clearTimeout(discoveryTimer);
	const done = () => {
		const line = document.querySelector('.material-note .pure-line');
		const to = line?.getBoundingClientRect();
		const from = pop.getBoundingClientRect();
		if (!to || !to.width || reducedMotion()) { pop.hidden = true; return; }
		const dx = to.left + to.width / 2 - (from.left + from.width / 2), dy = to.top + to.height / 2 - (from.top + from.height / 2);
		pop.animate([{ transform: 'translate(-50%, -50%)', opacity: 1 }, { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(${Math.max(0.15, to.width / from.width)})`, opacity: 0.2 }], { duration: 420, easing: 'cubic-bezier(0.5, 0, 0.3, 1)' }).finished.then(() => {
			pop.hidden = true;
			line.classList.remove('is-landing');
			void line.offsetWidth;
			line.classList.add('is-landing');
		}).catch(() => (pop.hidden = true));
	};
	discoveryTimer = setTimeout(done, reducedMotion() ? 1200 : 1700);
	pop.onclick = () => { clearTimeout(discoveryTimer); done(); };
}

function pureLine(key) {
	const m = MATERIALS[key];
	const { peak, lost } = pureText(key);
	return `<b>Pure ${m.label.toLowerCase()}</b>: ${peak}${lost.length ? `, but ${lost.join(', ')} sink lower` : ''}.`;
}

const PART_JOB = { head: 'power & crit', haft: 'durability & block', grip: 'speed & magic' };
const PART_LABEL = { head: 'Head', haft: 'Haft', grip: 'Grip' };

function selectPart(part) {
	activePart = part;
	for (const b of document.querySelectorAll('[data-part]')) b.setAttribute('aria-pressed', String(b.dataset.part === part));
	$('part-now').innerHTML = `<b>${PART_LABEL[part]}</b> <span>${PART_JOB[part]}</span> · pick its material <small>(tap the weapon for another part)</small>`;
	if (draft?.colours) forgeView?.highlight(part, MATERIALS[draft.colours[part]].base);
	renderSwatches();
	renderRuler();
	if (draft?.stats) renderStats();
}

// A note by your finger: which part you picked and what it's for.
let tipTimer = 0;
function showPartTip(part, at, text = null) {
	const tip = $('part-tip');
	tip.innerHTML = text ?? `<b>${PART_LABEL[part]}</b> · ${PART_JOB[part]}<br><small>pick its material below ↓</small>`;
	tip.hidden = false;
	// To the right of the weapon (it stands in the middle), level with the
	// tap, so the note never covers the part it names.
	const box = $('forge-stage').getBoundingClientRect();
	tip.style.maxWidth = `${Math.max(120, Math.min(190, box.width * 0.34))}px`;
	const w = tip.offsetWidth, h = tip.offsetHeight;
	tip.style.left = `${Math.max(8, box.width - w - 10)}px`;
	tip.style.top = `${Math.max(8, Math.min(box.height - h - 8, at.y - h / 2))}px`;
	tip.classList.remove('is-on');
	void tip.offsetWidth;
	tip.classList.add('is-on');
	clearTimeout(tipTimer);
	// A part's note stays up (it names what's selected); passing messages fade.
	if (!part) tipTimer = setTimeout(() => (tip.hidden = true), 2400);
}

// ---- forge panel: choose each part's material, read what it gives ----

// Little drawn icons for the six materials: ingot, ingot, nugget, shard,
// bone and a log end. Ink outlines, the material's own colours.
const MATERIAL_ICON = {
	iron: '<path d="M6 26 L12 14 H36 L42 26 Z" fill="#8E949A"/><path d="M12 14 H36 L33 9 H15 Z" fill="#B9BEC3"/><path d="M16 12 L18 10" stroke="#fff" stroke-width="2"/>',
	bronze: '<path d="M6 26 L12 14 H36 L42 26 Z" fill="#B9783F"/><path d="M12 14 H36 L33 9 H15 Z" fill="#D69B62"/><path d="M16 12 L18 10" stroke="#FBE3C4" stroke-width="2"/>',
	gold: '<path d="M9 24 C6 18 12 12 18 13 C21 8 30 8 33 13 C40 13 43 20 39 25 C33 29 15 29 9 24 Z" fill="#E2B33C"/><path d="M34 6 L35 9 L38 10 L35 11 L34 14 L33 11 L30 10 L33 9 Z" fill="#fff"/><path d="M15 18 Q18 15 21 17" stroke="#FFF1B8" stroke-width="2" fill="none"/>',
	obsidian: '<path d="M16 28 L10 16 L20 4 L30 10 L38 26 Z" fill="#3A3440"/><path d="M20 4 L22 18 L16 28 M22 18 L38 26 M22 18 L30 10" stroke="#8A7F96" stroke-width="1.5" fill="none"/>',
	bone: '<path d="M12 12 C8 8 3 13 7 16 C3 19 8 24 12 20 L34 20 C38 24 43 19 39 16 C43 13 38 8 34 12 Z" fill="#E9DDC2"/>',
	oak: '<ellipse cx="24" cy="17" rx="15" ry="11" fill="#A67C52"/><ellipse cx="24" cy="17" rx="10" ry="7" fill="none" stroke="#5C3F24" stroke-width="1.5"/><ellipse cx="24" cy="17" rx="5" ry="3.5" fill="none" stroke="#5C3F24" stroke-width="1.5"/><path d="M27 8 L24 15" stroke="#5C3F24" stroke-width="1.5"/>',
	// The rare six, drawn to match: a cut gem in three colours, a dark ingot,
	// a leafy branch, and a gold nugget with its comet tail.
	diamond: '<path d="M10 13 L16 6 H32 L38 13 L24 29 Z" fill="#CFEFF5"/><path d="M10 13 H38 M16 6 L20 13 L24 29 L28 13 L32 6" stroke="#1B140F" stroke-width="1.5" fill="none"/><path d="M18 8 L16 11" stroke="#ffffff" stroke-width="2"/>',
	ruby: '<path d="M10 13 L16 6 H32 L38 13 L24 29 Z" fill="#C2203A"/><path d="M10 13 H38 M16 6 L20 13 L24 29 L28 13 L32 6" stroke="#1B140F" stroke-width="1.5" fill="none"/><path d="M18 8 L16 11" stroke="#F7A0AE" stroke-width="2"/>',
	sapphire: '<path d="M10 13 L16 6 H32 L38 13 L24 29 Z" fill="#2F5FC8"/><path d="M10 13 H38 M16 6 L20 13 L24 29 L28 13 L32 6" stroke="#1B140F" stroke-width="1.5" fill="none"/><path d="M18 8 L16 11" stroke="#A9C2F2" stroke-width="2"/>',
	darksteel: '<path d="M6 26 L12 14 H36 L42 26 Z" fill="#3A3D45"/><path d="M12 14 H36 L33 9 H15 Z" fill="#5C606A"/><path d="M16 12 L18 10" stroke="#9AA0AA" stroke-width="2"/>',
	worldtree: '<path d="M5 27 C14 22 25 15 40 6 L43 9 C28 18 17 25 7 30 Z" fill="#6E4A2E"/><path d="M24 17 C22 10 27 5 32 6 C32 12 28 16 24 17 Z" fill="#7A8F4E"/><path d="M30 12 C34 14 38 20 34 24 C30 21 29 16 30 12 Z" fill="#9DB36A"/>',
	meteorgold: '<path d="M4 8 L20 16 M8 4 L22 13 M2 14 L18 19" stroke="#E2B33C" stroke-width="2.5"/><path d="M18 22 C16 15 22 11 28 12 C34 10 40 15 38 22 C36 28 22 29 18 22 Z" fill="#EFE8D8"/><path d="M24 17 L26 15 M31 20 L33 19" stroke="#A89E86" stroke-width="2"/>',
};
// Blessing icons, drawn to match the material icons: heavy ink, flat
// colour, one highlight.
const BLESSING_ICON = {
	whetstone: '<path d="M6 21 L20 7 C22 5 26 6 26 9 C27 11 25 13 24 14 L10 27 C8 29 4 27 5 24 Z" fill="#8E949A"/><path d="M9 21 L19 11" stroke="#B9BEC3" stroke-width="2"/><path d="M24 22 L26 20 M27 25 L29 24 M22 26 L23 28" stroke="#E2B33C" stroke-width="2"/>',
	featherweight: '<path d="M26 4 C14 6 7 15 6 26 C15 24 24 16 26 4 Z" fill="#E9DDC2"/><path d="M6 26 L22 9 M12 18 L17 18 M10 21 L14 22" stroke="#1B140F" stroke-width="1.6" fill="none"/>',
	ironWill: '<path d="M16 3 L27 7 V15 C27 22 22 27 16 29 C10 27 5 22 5 15 V7 Z" fill="#8E949A"/><path d="M16 9 V23 M10 15 H22" stroke="#C8442A" stroke-width="3.5"/>',
	hawkEye: '<path d="M3 16 C8 8 24 8 29 16 C24 24 8 24 3 16 Z" fill="#fffaf0"/><circle cx="16" cy="16" r="5.5" fill="#B8892A"/><circle cx="16" cy="16" r="2.2" fill="#1B140F" stroke="none"/><path d="M13.5 13.5 L14.5 12.5" stroke="#fff" stroke-width="1.6"/>',
	riposte: '<path d="M8 22 C4 14 9 6 17 6 C23 6 27 10 27 15 L30 15 L25 21 L20 15 L23 15 C23 12 20 10 17 10 C12 10 10 15 12 20 Z" fill="#2F4BA0"/>',
	secondWind: '<path d="M16 28 C8 22 3 17 3 11 C3 6 8 3 12 5 C14 6 15 7 16 9 C17 7 18 6 20 5 C24 3 29 6 29 11 C29 17 24 22 16 28 Z" fill="#C8442A"/><path d="M16 11 V21 M11 16 H21" stroke="#fffaf0" stroke-width="3"/>',
	thorns: '<path d="M9 29 C11 20 13 12 20 3" stroke="#1B140F" stroke-width="6" fill="none"/><path d="M9 29 C11 20 13 12 20 3" stroke="#4F7A2E" stroke-width="2.8" fill="none"/><path d="M11 21 L6 19 L10 17 Z M14 13 L19 12 L16 9 Z M12 17 L16 18 L13 20 Z" fill="#4F7A2E"/>',
	reckless: '<path d="M16 29 C8 29 5 23 7 17 C8 13 11 11 11 6 C15 8 17 11 17 14 C19 12 19 9 19 7 C24 11 27 16 26 21 C25 26 21 29 16 29 Z" fill="#E9A23B"/><path d="M16 29 C12 29 11 26 12 23 C13 21 15 20 15 17 C18 19 20 22 20 24 C20 27 18 29 16 29 Z" fill="#C8442A"/>',
};
const blessingIcon = (key) => BLESSING_ICON[key]
	? `<svg class="bless-icon" viewBox="0 0 32 32" aria-hidden="true"><g stroke="#1B140F" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round">${BLESSING_ICON[key]}</g></svg>`
	: (BLESSINGS[key]?.icon || '');

// Each material's icon: drawn in heavy ink, the material's own colours.
const materialIcon = (key) => `<svg class="mat-icon" viewBox="0 0 48 32" aria-hidden="true"><g stroke="#1B140F" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round">${MATERIAL_ICON[key] || `<rect x="9" y="5" width="30" height="22" rx="5" fill="${MATERIALS[key]?.base || '#ccc'}"/><rect x="9" y="17" width="30" height="10" rx="5" fill="${MATERIALS[key]?.shade || '#999'}" stroke="none"/>`}</g></svg>`;

// The fight numbers for a set of materials (no blessing yet in the forge).
function numbersFor(colours) {
	const st = weaponStats(draft.analysis, draft.type, colours, draft.pxPerM, 1, draft.bands);
	return {
		power: st.power, crit: st.crit, durability: st.integrity, block: (BLOCK[draft.type] ?? 0.06) + st.block,
		speed: st.speed, magic: st.magic, weight: st.mass, reach: st.reach, levels: st.levels,
	};
}

const SPEC = [
	// key, label, decided by, bar range, format
	['power', 'Power', 'head', [7, 22], (v) => `${v.toFixed(0)}/hit`],
	['crit', 'Crit', 'head', [0.04, 0.3], (v) => pct(Math.min(1, v))],
	['durability', 'Durability', 'haft', [4, 36], (v) => (v === Infinity ? 'unbreakable' : `${v} blows`)],
	['block', 'Block', 'haft', [0, 0.25], (v) => pct(Math.max(0, v))],
	['speed', 'Speed', 'grip', [0.9, 4], (v) => v.toFixed(1)],
	['magic', 'Magic', 'grip', [0.5, 3], (v) => `×${v.toFixed(2)}`],
	['weight', 'Weight', 'shape', [0.5, 9], (v) => `${v.toFixed(1)} kg`],
	['reach', 'Reach', 'shape', [0.4, 1.6], (v) => `${v.toFixed(2)} m`],
];
const fin = (v) => (v === Infinity ? 60 : v);

// How this material compares with the other five choices for this part.
// What a material does in a part, against a fixed baseline (not the other
// materials): each aspect the part decides goes up when the material is
// rated above the middle (3 of 5) and down below it; the part's small knack
// on another part's aspect counts the same way; weight against iron's.
// +1 up, -1 down, 0 or absent: no change.
function effectsOf(part, key) {
	const m = MATERIALS[key];
	const out = {};
	for (const a of PART_ASPECTS[part]) out[a] = Math.sign((m.rating[a] ?? 3) - 3);
	for (const c of crossFor(part, key)) if (c.by) out[c.aspect] = out[c.aspect] || Math.sign(c.by);
	out.weight = Math.sign(Math.round((m.density - 1) * 10));
	return out;
}
function verdict(part, key) {
	const fx = effectsOf(part, key);
	const pros = [], cons = [];
	// Names only: the numbers stay hidden until the weapon is finished.
	for (const [k, label] of SPEC) {
		if (k === 'reach' || k === 'weight' || !fx[k]) continue;
		(fx[k] > 0 ? pros : cons).push(label);
	}
	if (fx.weight) (fx.weight > 0 ? cons : pros).push(fx.weight > 0 ? 'Heavier' : 'Lighter');
	return { pros, cons };
}

let noteInfo = false; // the material note's ⓘ: how this part works
function renderSwatches() {
	const box = $('swatches');
	box.innerHTML = '';
	for (const [key, m] of Object.entries(MATERIALS)) {
		const b = document.createElement('button');
		b.className = 'swatch';
		b.style.setProperty('--swatch', m.base);
		b.setAttribute('aria-pressed', String(draft.colours[activePart] === key));
		b.setAttribute('aria-label', `Use ${m.label} for the ${activePart}`);
		// Two little bars: how good this material is at this part's two jobs.
		b.innerHTML = `${materialIcon(key)}<span>${m.label}</span>`;
		b.addEventListener('click', () => {
			if (draft.colours[activePart] === key) return;
			const wasPure = pureOf(draft.colours);
			draft.colours[activePart] = key;
			forgeView?.setColours(draft.colours);
			forgeView?.highlight(activePart, m.base);
			refreshDraft();
			renderSwatches();
			renderStats(true);
			renderRuler();
			const pure = pureOf(draft.colours);
			if (pure && !wasPure) showDiscovery(pure);
		});
		box.appendChild(b);
	}
	const key = draft.colours[activePart];
	const m = MATERIALS[key];
	const { pros, cons } = verdict(activePart, key);
	const pure = pureOf(draft.colours);
	// How it all works is in the forge's guide (the ⓘ at the top).
	$('material-note').innerHTML = `
		<p class="choice-head"><b>${m.label} ${activePart}</b> <span>${esc(m.note)}</span></p>
		${pros.length || cons.length ? prosCons({ pros, cons }) : '<p class="choice-sub">Middle of the pack on everything.</p>'}
		${pure ? `<p class="pure-line"><span class="pure-found">Discovered!</span> ${pureLine(pure)}</p>` : ''}`;
}

// One spec sheet. Rows are built once so bars glide when a choice changes
// them; the rows the current part decides are lit.
let lastNumbers = null;
function renderStats(changed = false) {
	const n = numbersFor(draft.colours);
	const box = $('forge-stats');
	if (!box.children.length) {
		box.innerHTML = SPEC.map(([k, label, by]) => `
			<div class="spec-row" data-spec="${k}" data-by="${by}">
				<span class="spec-by">${by}</span><span class="spec-label">${label}</span>
				<span class="stat-bar"><i></i></span><span class="stat-num"></span><span class="spec-delta" aria-hidden="true"></span>
			</div>`).join('');
	}
	const fx = effectsOf(activePart, draft.colours[activePart]);
	void changed;
	for (const [k, , by, [lo, hi], fmt] of SPEC) {
		const row = box.querySelector(`[data-spec="${k}"]`);
		row.classList.toggle('is-lit', by === activePart);
		// Rows this part also nudges a little get a lighter mark.
		const also = CROSS.some((c) => c.part === activePart && c.aspect === k);
		row.classList.toggle('is-nudged', also);
		row.querySelector('.spec-by').textContent = by;
		const v = n[k];
		// Material stats fill by level out of 6: a strong mixed build tops out
		// at 75% (level 4.5), only an extreme build fills the bar. Weight and
		// reach keep their physical scale.
		const lvl = n.levels?.[k];
		const w = lvl != null ? Math.max(4, Math.min(100, (100 * lvl) / 6)) : v === Infinity ? 100 : Math.max(4, Math.min(100, (100 * (v - lo)) / (hi - lo)));
		row.querySelector('i').style.width = `${w}%`;
		row.querySelector('.stat-num').textContent = fmt(v);
		row.setAttribute('aria-label', `${row.querySelector('.spec-label').textContent}: ${Math.round(w / 20)} of 5`);
		// The arrow stays: what this part's material does to this stat, against
		// the fixed baseline (see effectsOf). Heavier is the bad way for weight.
		const d = row.querySelector('.spec-delta');
		const e = fx[k] || 0;
		const good = k === 'weight' ? e < 0 : e > 0;
		d.textContent = e > 0 ? '▲' : e < 0 ? '▼' : '';
		d.className = `spec-delta ${e ? `is-on ${good ? 'is-good' : 'is-bad'}` : ''}`;
	}
	lastNumbers = n;
}

function goForge() {
	show('forge');
	$('forge-type').textContent = TYPES[draft.type].label.toLowerCase();
	selectPart('head');
	renderStats();
	setPen(false);
	// The part note names what's selected from the start.
	setTimeout(() => current === 'forge' && showPartTip(activePart, { x: 0, y: $('forge-stage').clientHeight * 0.3 }), 500);
	mount3d($('forge-stage'), forgeView, () => {
		if (current !== 'forge') return;
		forgeView.setWeapon(draft, { fold: true });
		forgeView.highlight(activePart, MATERIALS[draft.colours[activePart]].base);
	}, $('forge-fallback'));
	requestAnimationFrame(renderRuler);
}

// ---- part ruler: your drawing, stood upright, with seams you can drag ----

const rulerEl = $('ruler');
const rulerCanvas = $('ruler-canvas');
const KNOB = 26; // room on the right for the seam handles

const currentBands = () => partBands(draft.analysis, draft.pxPerM, draft.bands);

function rulerGeom() {
	const a = draft.analysis;
	const w = rulerEl.clientWidth, h = rulerEl.clientHeight;
	const pad = 10;
	let u0 = Infinity, u1 = -Infinity;
	for (const q of a.local) { u0 = Math.min(u0, q.u); u1 = Math.max(u1, q.u); }
	const s = Math.min((w - KNOB - pad * 2) / (u1 - u0 || 1), (h - pad * 2) / a.L);
	const top = (h - a.L * s) / 2;
	const cx = (w - KNOB) / 2 + 2;
	const mid = (u0 + u1) / 2;
	return {
		w, h, s, u0, u1,
		x: (u) => cx + (u - mid) * s,
		uOfX: (x) => mid + (x - cx) / s,
		y: (v) => top + (a.far - v) * s,
		yOfT: (t) => top + (1 - t) * a.L * s,
		tOfY: (y) => 1 - (y - top) / (a.L * s),
	};
}

function renderRuler() {
	if (!draft?.analysis || current !== 'forge' || !rulerEl.clientHeight) return;
	const g = rulerGeom();
	const dpr = Math.min(3, devicePixelRatio || 1);
	rulerCanvas.width = Math.round(g.w * dpr);
	rulerCanvas.height = Math.round(g.h * dpr);
	const c = rulerCanvas.getContext('2d');
	c.setTransform(dpr, 0, 0, dpr, 0, 0);
	c.clearRect(0, 0, g.w, g.h);
	const bands = currentBands();
	const trace = () => {
		c.beginPath();
		draft.analysis.local.forEach((q, i) => (i ? c.lineTo(g.x(q.u), g.y(q.v)) : c.moveTo(g.x(q.u), g.y(q.v))));
		c.closePath();
	};
	// Each part in its material, the chosen part hatched. Seams can lean,
	// so parts are regions either side of each seam line.
	const a = draft.analysis;
	const lines = { grip: seamLine(a, bands, 'grip'), head: seamLine(a, bands, 'head') };
	const uL = g.u0 - 40, uR = g.u1 + 40, vTop = a.far + 60, vBot = a.vMin - 60;
	const side = (l, above) => {
		c.beginPath();
		c.moveTo(g.x(uL), g.y(l.v0 + l.k * (uL - l.u0)));
		c.lineTo(g.x(uR), g.y(l.v0 + l.k * (uR - l.u0)));
		c.lineTo(g.x(uR), g.y(above ? vTop : vBot));
		c.lineTo(g.x(uL), g.y(above ? vTop : vBot));
		c.closePath();
	};
	const region = (part) => {
		if (part === 'grip') { side(lines.grip, false); c.clip(); }
		else if (part === 'head') { side(lines.head, true); c.clip(); }
		else { side(lines.grip, true); c.clip(); side(lines.head, false); c.clip(); }
	};
	if (bands.headPath || bands.gripPath) {
		// Drawn seams: paint the parts straight from the part grid.
		const m = partMask(a, bands);
		const img = document.createElement('canvas');
		img.width = m.W;
		img.height = m.H;
		const ig = img.getContext('2d');
		const data = ig.createImageData(m.W, m.H);
		const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
		const cols = { 1: rgb(MATERIALS[draft.colours.grip].base), 2: rgb(MATERIALS[draft.colours.haft].base), 3: rgb(MATERIALS[draft.colours.head].base) };
		const activeCode = { grip: 1, haft: 2, head: 3 }[activePart];
		for (let j = 0; j < m.H; j++) for (let i = 0; i < m.W; i++) {
			const code = m.cells[j * m.W + i];
			if (!code) continue;
			const o = ((m.H - 1 - j) * m.W + i) * 4;
			const hatch = code === activeCode && (i + j) % 5 < 1 ? 0.55 : 1;
			const [r, gg, bb] = cols[code];
			data.data[o] = r * hatch; data.data[o + 1] = gg * hatch; data.data[o + 2] = bb * hatch; data.data[o + 3] = 255;
		}
		ig.putImageData(data, 0, 0);
		c.save();
		trace();
		c.clip();
		c.imageSmoothingEnabled = false;
		const vTop = m.v0 + m.H * m.cell;
		c.drawImage(img, g.x(m.u0), g.y(vTop), m.W * m.cell * g.s, m.H * m.cell * g.s);
		c.restore();
	}
	for (const part of (bands.headPath || bands.gripPath) ? [] : ['grip', 'haft', 'head']) {
		c.save();
		trace();
		c.clip();
		region(part);
		c.fillStyle = MATERIALS[draft.colours[part]].base;
		c.fillRect(0, 0, g.w, g.h);
		if (part === activePart) {
			c.strokeStyle = 'rgba(27, 20, 15, 0.45)';
			c.lineWidth = 1.5;
			for (let x = -g.h; x < g.w; x += 6) { c.beginPath(); c.moveTo(x, g.h); c.lineTo(x + g.h, 0); c.stroke(); }
		}
		c.restore();
	}
	trace();
	c.strokeStyle = C.ink;
	c.lineWidth = 2.5;
	c.lineJoin = 'round';
	c.stroke();
	// The seams, at the angle they were drawn.
	c.setLineDash([4, 3]);
	c.lineWidth = 2;
	const paths = seamPaths(a, bands);
	for (const which of ['grip', 'head']) {
		const l = lines[which];
		c.beginPath();
		if (bands[`${which}Path`]) {
			// A drawn seam: the line as drawn, carried to the edges it reaches.
			paths[which].forEach(([u, v], i) => (i ? c.lineTo(g.x(u), g.y(v)) : c.moveTo(g.x(u), g.y(v))));
		} else {
			const span = (g.u1 - g.u0) / 2 + 14;
			c.moveTo(g.x(l.u0 - span), g.y(l.v0 - l.k * span));
			c.lineTo(g.x(l.u0 + span), g.y(l.v0 + l.k * span));
		}
		c.stroke();
	}
	c.setLineDash([]);
	for (const el of rulerEl.querySelectorAll('[data-seam]')) {
		const t = bands[el.dataset.seam];
		el.style.top = `${g.yOfT(t)}px`;
		el.classList.toggle('is-armed', pen.on && pen.seam === el.dataset.seam);
	}
}

// ---- the seam pen: draw a line across the weapon, the nearer seam moves there ----

const pen = { on: false, seam: null, pts: [], el: $('seam-pen') };
function setPen(seam) {
	const on = !!seam;
	pen.on = on;
	pen.seam = seam || null;
	pen.pts = [];
	// Wipe the drawn stroke whenever the pen comes up or goes down.
	pen.el.getContext('2d').clearRect(0, 0, pen.el.width, pen.el.height);
	pen.el.hidden = !on;
	$('forge-stage').classList.toggle('is-penning', on);
	if (forgeView) forgeView.faceOn = on;
	// The hints are icons: turn and tap, or the pen while drawing a seam.
	const hints = $('forge-note');
	for (const el of hints.querySelectorAll('[data-hint]')) el.hidden = on ? el.dataset.hint !== 'pen' : el.dataset.hint === 'pen';
	hints.setAttribute('aria-label', on ? `Draw where the ${seam === 'headStart' ? 'head starts' : 'grip ends'}, across the weapon` : 'Drag to turn, tap a part');
	for (const el of rulerEl.querySelectorAll('[data-seam]')) el.classList.toggle('is-armed', on && pen.seam === el.dataset.seam);
	if (on) {
		const r = $('forge-stage').getBoundingClientRect();
		pen.el.width = r.width * devicePixelRatio;
		pen.el.height = r.height * devicePixelRatio;
		pen.el.getContext('2d').clearRect(0, 0, pen.el.width, pen.el.height);
	}
}
function penDraw() {
	const g = pen.el.getContext('2d');
	g.clearRect(0, 0, pen.el.width, pen.el.height);
	if (pen.pts.length < 2) return;
	g.save();
	g.scale(devicePixelRatio, devicePixelRatio);
	g.strokeStyle = C.red;
	g.lineWidth = 3.5;
	g.lineCap = g.lineJoin = 'round';
	g.setLineDash([9, 6]);
	g.beginPath();
	pen.pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
	g.stroke();
	g.restore();
}
pen.el.addEventListener('pointerdown', (e) => {
	try { pen.el.setPointerCapture(e.pointerId); } catch { /* not a live pointer */ }
	const r = pen.el.getBoundingClientRect();
	pen.pts = [{ x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY }];
});
pen.el.addEventListener('pointermove', (e) => {
	if (!pen.pts.length) return;
	const r = pen.el.getBoundingClientRect();
	pen.pts.push({ x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY });
	penDraw();
});
pen.el.addEventListener('pointerup', (e) => {
	const pts = pen.pts;
	const seam = pen.seam;
	if (!forgeView || !stage?.canvas) return setPen(false);
	// A tap, not a stroke: off the weapon, it puts the pen away; on it, the
	// pen stays ready.
	const travel = pts.reduce((t, p, i) => t + (i ? Math.hypot(p.cx - pts[i - 1].cx, p.cy - pts[i - 1].cy) : 0), 0);
	if (pts.length < 2 || travel < 10) {
		const onWeapon = forgeView.localAt(e.clientX, e.clientY, stage.canvas.getBoundingClientRect());
		return setPen(onWeapon ? seam : false);
	}
	// Where the line crosses the weapon, in the weapon's own frame.
	const rect = stage.canvas.getBoundingClientRect();
	// Sample every few pixels along the stroke, however fast it was drawn.
	const dense = [];
	for (let i = 1; i < pts.length; i++) {
		const p = pts[i - 1], q = pts[i];
		const n = Math.max(1, Math.ceil(Math.hypot(q.cx - p.cx, q.cy - p.cy) / 4));
		for (let j = 0; j < n; j++) dense.push({ cx: p.cx + ((q.cx - p.cx) * j) / n, cy: p.cy + ((q.cy - p.cy) * j) / n });
	}
	dense.push(pts[pts.length - 1]);
	const hits = dense.map((p) => forgeView.localAt(p.cx, p.cy, rect)).filter(Boolean);
	const mid = pts[pts.length >> 1];
	if (hits.length < 2) {
		// A stroke that never crossed the weapon cancels the seam: nobody
		// is made to keep drawing until it works.
		showPartTip(null, mid, 'Seam left as it was.');
		return setPen(false);
	}
	// A straight line through the hits: v = c + k·u, its lean is the seam's.
	const n = hits.length;
	const mu = hits.reduce((t, h) => t + h.u, 0) / n, mv = hits.reduce((t, h) => t + h.v, 0) / n;
	let su = 0, suv = 0;
	for (const h of hits) { su += (h.u - mu) ** 2; suv += (h.u - mu) * (h.v - mv); }
	const k = su > 25 ? suv / su : 0;
	const a = draft.analysis;
	// Where it crosses the weapon's middle line there.
	const bin = Math.max(0, Math.min(a.BINS - 1, Math.floor(((mv - a.vMin) / a.L) * a.BINS)));
	const vMid = mv + k * (a.center[bin] - mu);
	// Keep the line as drawn (thinned to every few pixels): curved or
	// short, it only splits what it actually crosses.
	const path = [];
	for (const h of hits) {
		const last = path[path.length - 1];
		if (!last || Math.hypot(h.u - last[0], h.v - last[1]) >= 3) path.push([h.u, h.v]);
	}
	moveSeam(seam, (vMid - a.vMin) / a.L, Math.atan(k), path.length >= 2 ? path : null);
	showPartTip(null, mid, seam === 'headStart' ? 'The <b>head</b> starts here.' : 'The <b>grip</b> ends here.');
	setTimeout(() => setPen(false), 500);
});

function moveSeam(seam, t, tilt, path = undefined) {
	const tiltKey = seam === 'headStart' ? 'headTilt' : 'gripTilt';
	const pathKey = seam === 'headStart' ? 'headPath' : 'gripPath';
	const b = { ...currentBands(), [seam]: t };
	if (tilt != null) b[tiltKey] = tilt;
	// A new drawing replaces the old one; nudging by keys makes it straight.
	if (path) b[pathKey] = path;
	else delete b[pathKey];
	draft.bands = clampBands(draft.analysis, b);
	refreshDraft();
	renderRuler();
	renderStats();
	// Maces and axes have a thick head: moving its seam reshapes the 3D.
	if (seam === 'headStart' && ['blunt', 'axe'].includes(draft.type) && forgeView?.weapon) {
		forgeView.setWeapon(draft, { keepView: true });
		forgeView.faceOn = pen.on;
		forgeView.highlight(activePart, MATERIALS[draft.colours[activePart]].base);
	} else forgeView?.setParts(draft);
}

// Touching anywhere outside the stage (but not a seam pen, which toggles
// itself), or pressing Escape, puts the pen away.
document.addEventListener('pointerdown', (e) => {
	if (!pen.on || pen.el.contains(e.target) || e.target.closest?.('[data-seam]')) return;
	setPen(false);
}, true);
document.addEventListener('keydown', (e) => { if (pen.on && e.key === 'Escape') setPen(false); });

// The seam pens on the ruler: tap one, then draw that seam on the weapon.
// Arrow keys still nudge (up/down) and lean (left/right) it.
for (const el of rulerEl.querySelectorAll('[data-seam]')) {
	el.addEventListener('click', (e) => {
		e.stopPropagation();
		setPen(pen.on && pen.seam === el.dataset.seam ? false : el.dataset.seam);
	});
	el.addEventListener('keydown', (e) => {
		const seam = el.dataset.seam, tiltKey = seam === 'headStart' ? 'headTilt' : 'gripTilt';
		const b = currentBands();
		const d = { ArrowUp: 0.01, ArrowDown: -0.01, PageUp: 0.05, PageDown: -0.05 }[e.key];
		const lean = { ArrowLeft: -0.08, ArrowRight: 0.08 }[e.key];
		if (!d && !lean) return;
		e.preventDefault();
		moveSeam(seam, b[seam] + (d || 0), (b[tiltKey] || 0) + (lean || 0));
	});
}
// Tap a part on the ruler to pick its material.
rulerCanvas.addEventListener('click', (e) => {
	const r = rulerEl.getBoundingClientRect();
	const g = rulerGeom();
	const t = g.tOfY(e.clientY - r.top);
	const a = draft.analysis;
	if (t >= 0 && t <= 1) selectPart(partOf(a, currentBands(), g.uOfX(e.clientX - r.left), a.vMin + t * a.L));
});
new ResizeObserver(() => renderRuler()).observe(rulerEl);

for (const b of document.querySelectorAll('[data-part]')) b.addEventListener('click', () => selectPart(b.dataset.part));

// ------------------------------------------------------------ empower ---

const STEPS = ['quench', 'blessing']; // the fighter is chosen before each duel
const stepDone = (step) => (step === 'quench' ? !!draft.trait : step === 'blessing' ? !!draft.blessing : !!draft.wielder);

function goEmpower(step = draft.step || 'quench') {
	// The fighters will be needed at the wielder step: start fetching now.
	threeReady.then((ok) => ok && preloadRigs?.().catch(() => {}));
	threeReady.then((ok) => ok && mod3d?.preloadSmithy().catch(() => {}));
	draft.step = step;
	// Offers are three visitors, each with a blessing (older drafts: keys).
	if (!draft.offers || typeof draft.offers[0] === 'string') draft.offers = offerBlessers();
	show('empower');
	$('empower-name').textContent = TYPES[draft.type].label.toLowerCase();
	renderEmpower();
}

function renderEmpower(fresh = false) {
	// The carousel's 3D only runs while its step is open.
	if (draft.step !== 'wielder' && stage?.view === carouselView) stage.unmount();
	if (draft.step !== 'quench' && stage?.view === quenchView && quenchView) stage.unmount();
	if (draft.step !== 'blessing' && stage?.view === blessView && blessView) stage.unmount();
	const i = STEPS.indexOf(draft.step);
	// Where you are, in one line (the step tabs are hidden to save room).
	$('empower-step').textContent = `Step ${i + 1} of ${STEPS.length} · ${draft.step === 'quench' ? 'Quench' : 'Blessing'}`;
	for (const li of $('stepper').children) {
		const k = STEPS.indexOf(li.dataset.step);
		li.classList.toggle('is-current', k === i);
		li.classList.toggle('is-done', k !== i && stepDone(li.dataset.step));
		// You can jump back, or forward only past finished steps.
		li.querySelector('button').disabled = k > i && !STEPS.slice(0, k).every(stepDone);
	}
	for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== draft.step;
	const next = $('step-next');
	next.disabled = !stepDone(draft.step);
	next.textContent = draft.step === STEPS[STEPS.length - 1] ? 'Finish →' : 'Next →';
	({ quench: () => renderQuench(fresh), blessing: renderBlessings })[draft.step]?.();
}

function prosCons({ pros, cons }) {
	return `<ul class="pros">${pros.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>${cons.length ? `<ul class="cons">${cons.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}`;
}

const strengthText = (w) => `×${(w.strength ?? RARITY[w.rarity]?.power ?? 1).toFixed(2)}`;
const powerName = (w) => `${w.oddity ? '1 of 1' : RARITY[w.rarity].label} ${TRAITS[w.trait].label}`;
// A weapon's grade is its power's rarity: common, rare, legendary (an
// oddity is one of a kind). None before it has a power.
// What kind of weapon to call it: a one-of-a-kind weapon is a relic, not its
// weapon type (the Buster Sword fights like a sword, but it's a relic).
const ODDITY_CLASS = 'relic';
const kindLabel = (w) => (w.oddity ? ODDITY_CLASS : TYPES[w.type].label.toLowerCase());
// A relic is one of a kind: the player's copy, if they've already found it.
const ownedRelic = (key) => (key ? store.data.weapons.find((w) => w.oddity === key) || null : null);
const rarityKey = (w) => (!TRAITS[w.trait] ? null : w.oddity ? 'unique' : RARITY[w.rarity] ? w.rarity : 'common');
const rarityLabel = (w) => ({ unique: '1 of 1' }[rarityKey(w)] || RARITY[rarityKey(w)]?.label || '');
function setRarityBadge(el, w) {
	const k = rarityKey(w);
	el.hidden = !k;
	if (!k) return;
	el.className = `${el.className.replace(/\s*is-(common|rare|legendary|unique)/g, '')} is-${k}`;
	el.textContent = rarityLabel(w);
}

// Which liquid is on the bench: tapping a liquid only chooses it (the tub
// fills with it); the button on its card does the quench.
let benchLiquid = null;
const quenchesLeft = () => 1 + MAX_REQUENCH - draft.quenches;

function renderQuench(fresh) {
	const left = quenchesLeft();
	benchLiquid ||= draft.liquid || Object.keys(LIQUIDS).find((k) => draft.stats.affinity?.[LIQUIDS[k].grants]) || 'snowmelt';
	// Flasks in the smithy's top-right corner: full ones are quenches left.
	const total = 1 + MAX_REQUENCH;
	const flask = (full) => `<svg class="flask-icon${full ? ' is-full' : ''}" viewBox="0 0 20 28" aria-hidden="true"><path class="glass" d="M7 2h6v7l5 11a4 4 0 0 1-3.6 6H5.6A4 4 0 0 1 2 20l5-11z"/><path class="fill" d="M4.2 17h11.6l1.7 3.6a2.2 2.2 0 0 1-2 3.4H4.5a2.2 2.2 0 0 1-2-3.4z"/></svg>`;
	$('quench-counter').innerHTML = Array.from({ length: total }, (_, k) => flask(k < left)).join('');
	$('quench-counter').setAttribute('aria-label', left > 0 ? `${left} of ${total} quenches left` : 'No quenches left');
	const box = $('liquids');
	box.innerHTML = '';
	for (const [key, l] of Object.entries(LIQUIDS)) {
		const t = TRAITS[l.grants];
		const loves = !!draft.stats.affinity?.[l.grants];
		const b = document.createElement('button');
		b.className = `liquid${draft.liquid === key && draft.trait ? ' is-last' : ''}`;
		b.setAttribute('role', 'radio');
		b.setAttribute('aria-checked', String(benchLiquid === key));
		b.style.setProperty('--power', t.colour);
		b.style.setProperty('--liquid', l.tint);
		b.innerHTML = `<span class="drop" aria-hidden="true"></span><span class="liquid-name">${l.label}</span><span class="liquid-power">${t.label}${loves ? ' <b title="Your grip loves this power">★</b>' : ''}</span>`;
		b.setAttribute('aria-label', `${l.label}: grants ${t.label}${loves ? ', your grip loves it' : ''}`);
		b.addEventListener('click', () => {
			benchLiquid = key;
			quenchView?.setLiquid(l.tint);
			renderQuench();
		});
		box.appendChild(b);
	}
	renderLiquidCard(left);
	$('quench-help').innerHTML = `A smith quenches hot steel by plunging it into a tub of liquid to harden it. Here, the liquid also gives the weapon its power: each one always grants the power written on it, and luck decides how strong. Strength runs from <b>×${STRENGTH.min.toFixed(2)}</b> to <b>×${(STRENGTH.min + STRENGTH.span).toFixed(2)}</b>; from ×${RARITY.rare.from.toFixed(2)} it's called rare, from ×${RARITY.legendary.from.toFixed(2)} legendary. Your grip's magic (×${draft.stats.magic.toFixed(2)}) pushes rolls upward, and ★ marks powers your grip's material adds 20% to.`;
	// The power lives on the smithy as a seal, top left; tap to see it.
	$('trait-card').hidden = true;
	renderPowerBadge();
	// The smithy: mount it once; keep the weapon while it's the same draft.
	mount3d($('quench-stage'), ensureQuenchView(), () => {
		if (current !== 'empower' || draft.step !== 'quench') return;
		quenchView.setLiquid(LIQUIDS[benchLiquid].tint);
		if (quenchView.record !== draft && !quenchView.busy) quenchView.setWeapon(draft, { cooled: !!draft.trait });
	}, $('quench-fallback'));
}

function ensureQuenchView() {
	if (!quenchView && mod3d) quenchView = new mod3d.QuenchView({ onSplash: hiss });
	sfx.preload(['sizzle']);
	return quenchView;
}

function hiss() {
	sfx.play('sizzle', { volume: 0.7 });
	const h = $('quench-hiss');
	h.classList.remove('is-on');
	void h.offsetWidth;
	h.classList.add('is-on');
}

// The chosen liquid: what it grants, in plain words, your odds, and the button.
function renderLiquidCard(left) {
	const key = benchLiquid;
	const l = LIQUIDS[key];
	const t = TRAITS[l.grants];
	const odds = quenchOdds(key, draft.stats, draft.used[key] || 0);
	const common = 1 - odds.rare, rare = odds.rare - odds.legendary, legendary = odds.legendary;
	const seg = (k, v, label) => `<span class="odds-seg is-${k}" style="flex-grow:${Math.max(0.001, v)}" title="${label} ${pct(v)}"></span>`;
	const gripMat = MATERIALS[draft.colours.grip]?.label.toLowerCase() || 'grip';
	const same = draft.trait && draft.liquid === key;
	const steeped = draft.used[key] || 0;
	const what = !draft.trait ? '' : same ? `Same liquid: keeps ${t.label} and rolls its strength again (now ${strengthText(draft)}). It has soaked in ${steeped === 1 ? 'once' : `${steeped} times`}, so the odds lean higher.` : `Replaces your ${powerName(draft)} ${strengthText(draft)}.${steeped ? ' This tub knows it already: better odds.' : ''}`;
	$('liquid-card').style.setProperty('--power', t.colour);
	$('liquid-card').style.setProperty('--liquid', l.tint);
	$('liquid-card').innerHTML = `
		<p class="liquid-head"><span class="drop" aria-hidden="true"></span><b>${l.label}</b> <span class="arrow">gives</span> <span class="power-chip">${t.label}</span></p>
		<p class="liquid-blurb">${esc(TRAIT_BLURB[l.grants] || '')}</p>
		<div class="odds" aria-label="Chance: common ${pct(common)}, rare ${pct(rare)}, legendary ${pct(legendary)}">
			<span class="odds-bar">${seg('common', common, 'Common')}${seg('rare', rare, 'Rare')}${seg('legendary', legendary, 'Legendary')}</span>
			<span class="odds-key"><span>Common ${pct(common)}</span><span>Rare ${pct(rare)}</span><span>Legendary ${pct(legendary)}</span></span>
		</div>
		${odds.bonus > 1.005 ? `<p class="liquid-love">★ Your ${gripMat} grip loves ${t.label.toLowerCase()}: it comes out ${pct(odds.bonus - 1)} stronger.</p>` : ''}
		${what ? `<p class="liquid-what">${esc(what)}</p>` : ''}
		<button class="btn btn-primary quench-go" data-action="quench-go" ${left <= 0 || quenchView?.busy ? 'disabled' : ''}>${left <= 0 ? 'No quenches left' : `${draft.trait ? 'Re-quench' : 'Quench'} in ${l.label}`}</button>`;
}

// The power card: seal, name, strength bar (with rare and legendary marks)
// and what it does at this strength. shown: the strength the bar shows now
// (the quench modal counts it up).
const strengthAt = (x) => `${(100 * (x - STRENGTH.min)) / (STRENGTH.span * 1.2)}%`;
function powerCardHtml(w, shown = null) {
	const t = TRAITS[w.trait];
	const { fx, potency } = traitFx(w);
	const st = w.strength ?? RARITY[w.rarity].power;
	const r = w.type === 'oddity' ? '1 of 1' : RARITY[w.rarity].label;
	const bar = shown ?? st;
	// The seal is the headline: power and rarity. No title repeating it.
	return `
		<div class="wax-seal is-hero" style="--seal:${t.colour}">${t.label}<small>${r}</small></div>
		<p class="power-kind">${t.kind} power · from ${LIQUIDS[w.liquid]?.label || 'the tub'}</p>
		<div class="strength" role="meter" aria-valuemin="${STRENGTH.min}" aria-valuemax="${STRENGTH.min + STRENGTH.span * 1.2}" aria-valuenow="${st}" aria-label="Strength ${strengthText(w)}">
			<span class="strength-bar"><i style="width:${strengthAt(bar)}"></i><b style="left:${strengthAt(RARITY.rare.from)}" title="Rare"></b><b style="left:${strengthAt(RARITY.legendary.from)}" title="Legendary"></b></span>
			<span class="strength-num">×${bar.toFixed(2)}</span>
		</div>
		${prosCons(describe(fx, potency))}
		<p class="power-help">${w.prevTrait ? `Replaced ${esc(w.prevTrait)}. ` : ''}${Math.abs(potency - st) > 0.005 ? `Your grip's magic${WIELDERS[w.wielder] ? ' and fighter make' : ' makes'} it ×${potency.toFixed(2)} in the arena. ` : ''}Numbers above are at that strength.</p>`;
}

// ---- the quench result: a card that says what the liquid gave ----

const quenchModal = $('quench-modal');

function renderPowerBadge() {
	const b = $('power-badge');
	b.hidden = !draft.trait || quenchModal.open;
	if (!draft.trait) return;
	const t = TRAITS[draft.trait];
	const r = draft.type === 'oddity' ? '1 of 1' : RARITY[draft.rarity].label;
	b.style.setProperty('--seal', t.colour);
	b.innerHTML = `<span class="wax-seal">${t.label}<small>${r}</small></span><span class="power-badge-num">${strengthText(draft)}</span>`;
	b.setAttribute('aria-label', `Your weapon's power: ${r} ${t.label} ${strengthText(draft)}. Show details.`);
}

// The card grows out of the badge and shrinks back into it.
function badgeMorph(card, opening) {
	const badge = $('power-badge');
	const was = badge.hidden;
	badge.hidden = false;
	const from = badge.getBoundingClientRect();
	badge.hidden = was;
	const to = card.getBoundingClientRect();
	if (reducedMotion() || !from.width || !to.width) return Promise.resolve();
	const dx = from.left + from.width / 2 - (to.left + to.width / 2);
	const dy = from.top + from.height / 2 - (to.top + to.height / 2);
	const k = Math.max(0.12, from.width / to.width);
	const small = { transform: `translate(${dx}px, ${dy}px) scale(${k})`, opacity: 0.4 };
	const big = { transform: 'none', opacity: 1 };
	return card.animate(opening ? [small, big] : [big, small], { duration: 360, easing: 'cubic-bezier(0.3, 1.2, 0.5, 1)' }).finished.catch(() => {});
}

function openQuenchModal() {
	const st = draft.strength ?? 1;
	$('quench-modal-title').textContent = draft.prevTrait ? 'Re-quenched' : 'Quenched';
	quenchModal.style.setProperty('--power', TRAITS[draft.trait].colour);
	const result = $('quench-result');
	result.innerHTML = powerCardHtml(draft, STRENGTH.min);
	const left = quenchesLeft();
	$('quench-left').textContent = ''; // the flasks already show how many are left
	$('quench-left').hidden = true;
	void left;
	if (!quenchModal.open) {
		quenchModal.showModal();
		$('power-badge').hidden = true;
		badgeMorph(quenchModal, true);
	}
	// The strength bar fills, then the number lands.
	const bar = result.querySelector('.strength-bar i');
	const num = result.querySelector('.strength-num');
	const t0 = performance.now();
	const step = (now) => {
		const k = reducedMotion() ? 1 : Math.min(1, (now - t0) / 700);
		const v = STRENGTH.min + (st - STRENGTH.min) * (1 - (1 - k) ** 3);
		bar.style.width = strengthAt(v);
		num.textContent = `×${v.toFixed(2)}`;
		if (k < 1) requestAnimationFrame(step);
	};
	requestAnimationFrame(step);
}

let closing = false;
async function closeQuenchModal() {
	if (!quenchModal.open || closing) return;
	closing = true;
	await badgeMorph(quenchModal, false);
	quenchModal.close();
	closing = false;
	const b = $('power-badge');
	renderPowerBadge();
	b.classList.remove('is-landing');
	void b.offsetWidth;
	b.classList.add('is-landing');
}
// A tap on the dim backdrop (outside the card) closes it too.
quenchModal.addEventListener('click', (e) => { if (e.target === quenchModal) closeQuenchModal(); });
quenchModal.addEventListener('close', () => renderEmpower());
// Esc shrinks it back into the seal too.
quenchModal.addEventListener('cancel', (e) => { e.preventDefault(); closeQuenchModal(); });

// Tap the smithy mid-plunge to skip to the result.
$('quench-stage').addEventListener('click', (e) => {
	if (e.target.closest('.power-badge')) return;
	if (quenchView?.busy) quenchView.skip();
});

function quench(liquid) {
	if (quenchesLeft() <= 0 || quenchView?.busy) return;
	if (draft.trait) draft.prevTrait = `${powerName(draft)} ${strengthText(draft)}`;
	const q = rollQuench(liquid, draft.stats, Math.random, draft.used[liquid] || 0);
	draft.trait = q.trait;
	draft.strength = q.strength;
	draft.rarity = q.rarity;
	draft.liquid = liquid;
	draft.used[liquid] = (draft.used[liquid] || 0) + 1;
	draft.quenches += 1;
	if (!draft.customName) draft.name = '';
	// Plunge it in the smithy; the result card opens once it's out.
	if (stage?.view === quenchView && quenchView?.weapon) {
		quenchView.quench(draft, () => { renderEmpower(true); openQuenchModal(); });
		renderEmpower();
	} else {
		renderEmpower(true);
		openQuenchModal();
	}
}

function renderBlessings() {
	const box = $('blessings');
	box.innerHTML = '';
	let missing = false;
	for (const o of draft.offers) {
		const who = BLESSERS[o.blesser];
		const b = BLESSINGS[o.blessing];
		const chosen = draft.blessing === o.blessing && draft.blesser === o.blesser;
		const pic = stage && mod3d ? mod3d.portrait(stage, who.look) : null;
		if (!pic) missing = true;
		const el = document.createElement('button');
		el.className = 'blesser';
		el.setAttribute('role', 'radio');
		el.setAttribute('aria-checked', String(chosen));
		el.style.setProperty('--glow', who.glow);
		el.innerHTML = `
			<span class="blesser-face">${pic ? `<img src="${pic}" alt="">` : `<span class="blesser-glyph">${blessingIcon(o.blessing)}</span>`}</span>
			<span class="blesser-text">
				<span class="blesser-name">${who.label}</span>
				<span class="blesser-gift">${blessingIcon(o.blessing)} ${b.label}</span>
				${prosCons(describe(b.fx))}
			</span>`;
		el.setAttribute('aria-label', `${who.label}: ${b.label}`);
		el.addEventListener('click', () => chooseBlesser(o));
		box.appendChild(el);
	}
	// Portraits need the fighter models; draw them once they arrive.
	if (missing) threeReady.then((ok) => ok && preloadRigs?.().then(() => current === 'empower' && draft.step === 'blessing' && renderBlessings()).catch(() => {}));
	// While the rite plays, its name sits in the middle of the scene.
	const rite = blessView?.rig?.script;
	$('bless-note').hidden = !rite;
	if (rite) $('bless-note').textContent = `${BLESSERS[draft.blesser]?.label || 'Someone'} blesses it…`;
	mount3d($('bless-stage'), ensureBlessView(), () => {
		if (current !== 'empower' || draft.step !== 'blessing') return;
		if (blessView.record !== draft) {
			blessView.setWeapon(draft);
			const who = BLESSERS[draft.blesser];
			if (who && blessView.setBlesser(draft.blesser, who.look)) { blessView.glow.set(who.glow); blessView.blessedGlow = blessView.glow.clone(); }
		}
	}, $('bless-fallback'));
}

function ensureBlessView() {
	if (!blessView && mod3d) blessView = new mod3d.BlessView();
	return blessView;
}

// Someone steps up to the plinth and performs their rite.
function chooseBlesser(o) {
	if (blessView?.rig?.script) return; // let the rite finish
	draft.blessing = o.blessing;
	draft.blesser = o.blesser;
	refreshDraft(); // featherweight changes the weight
	const who = BLESSERS[o.blesser];
	const done = () => { renderEmpower(); blessToast(o); };
	if (blessView && stage?.view === blessView) {
		const there = blessView.setBlesser(o.blesser, who.look);
		if (there) {
			blessView.bless(who.glow, done, o.blessing);
			renderEmpower();
			return;
		}
		blessView.bless(who.glow, null, o.blessing);
	}
	done();
}

// What the blessing gave, popped up over the plinth for a few seconds.
let toastTimer = 0;
function blessToast(o) {
	const who = BLESSERS[o.blesser], b = BLESSINGS[o.blessing];
	const { pros, cons } = describe(b.fx);
	const t = $('bless-toast');
	t.style.setProperty('--glow', who.glow);
	t.innerHTML = `<span class="toast-icon" aria-hidden="true">${blessingIcon(o.blessing)}</span><span class="toast-text"><b>${esc(b.label)}</b><small>${esc(who.label)} blessed it. ${esc([...pros, ...cons].join('. '))}.</small></span>`;
	t.hidden = false;
	t.classList.remove('is-on');
	void t.offsetWidth;
	t.classList.add('is-on');
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => (t.hidden = true), 4200);
}
$('bless-toast').addEventListener('click', (e) => { e.stopPropagation(); $('bless-toast').hidden = true; });

// The wielder carousel: one fighter in front at a time, with their card.
const WIELDER_KEYS = Object.keys(WIELDERS);

// ---- choose a fighter: before every duel, whoever you like carries it ----

let pending = null; // { rec, foe, back }: foe is a challenger, or null for any
function chooseFighter(rec, foe = null, back = 'armory') {
	pending = { rec, foe, back, key: store.data.lastFighter && WIELDERS[store.data.lastFighter] ? store.data.lastFighter : WIELDER_KEYS[0] };
	show('fighter');
	const against = foe ? ` against ${WIELDERS[foe.wielder].label}` : '';
	$('fighter-sub').textContent = `Who carries ${rec.name} into the arena${against}? Turn the plinth to meet them.`;
	renderWielders(true);
}

function renderWielders(fresh = false) {
	if (!pending) return;
	const i = WIELDER_KEYS.indexOf(pending.key);
	const w = WIELDERS[pending.key];
	$('carousel-dots').innerHTML = WIELDER_KEYS.map((k, j) => `<span class="${j === i ? 'on' : ''}" style="--dot:${WIELDERS[k].look.body}"></span>`).join('');
	$('wielder-card').innerHTML = `
		<span class="choice-icon" style="--icon-bg:${w.look.body}">${w.role[0]}</span>
		<p class="choice-title">${w.label}</p><p class="choice-sub">${w.role} · ${i + 1} of ${WIELDER_KEYS.length}</p>
		${prosCons(describe(w.fx))}`;
	$('fighter-go').textContent = `Fight with ${w.label} →`;
	if (!fresh && stage?.view === carouselView) carouselView.select(i);
	else mount3d($('carousel-stage'), carouselView, () => current === 'fighter' && carouselView.setWielders(WIELDER_KEYS, hydrate(pending.rec), i), $('carousel-fallback'));
}

function turnCarousel(d) {
	if (!pending || current !== 'fighter') return;
	const i = WIELDER_KEYS.indexOf(pending.key);
	pending.key = WIELDER_KEYS[(i + d + WIELDER_KEYS.length) % WIELDER_KEYS.length];
	renderWielders();
}

// ----------------------------------------------------------- showcase ---

let showcaseMode = 'new';
let inspectId = null;

// The weapon's make-up as labelled rows: its power, its blessing, what it's
// made of. (Fighters aren't part of a weapon: they're chosen per duel.)
function kitChips(w) {
	const rows = [];
	// The power by name only; its rarity is the badge on the stage.
	if (TRAITS[w.trait]) rows.push(['Power', `<span class="kit-chip is-trait" style="--chip:${TRAITS[w.trait].colour}">${TRAITS[w.trait].label}</span>`]);
	if (BLESSINGS[w.blessing]) rows.push(['Blessing', `<span class="kit-chip is-mat">${blessingIcon(w.blessing)}${BLESSINGS[w.blessing].label}${BLESSERS[w.blesser] ? ` <small>from ${BLESSERS[w.blesser].label.replace(/^The /, 'the ')}</small>` : ''}</span>`]);
	if (ODDITY_BONUSES[w.bonus]) rows.push(['Oddity', `<span class="kit-chip">✧ ${ODDITY_BONUSES[w.bonus].label}</span>`]);
	rows.push(['Made of', ['head', 'haft', 'grip'].map((p) => `<span class="kit-chip is-mat">${materialIcon(w.colours[p])}${MATERIALS[w.colours[p]]?.label || ''} <small>${p}</small></span>`).join('')]);
	return rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

function kitDetails(w) {
	const parts = [];
	if (TRAITS[w.trait]) {
		const { fx, potency } = traitFx(w);
		parts.push(`<h3>${powerName(w)} ${strengthText(w)}</h3>${prosCons(describe(fx, potency))}`);
	}
	if (BLESSINGS[w.blessing]) parts.push(`<h3>${BLESSINGS[w.blessing].label}</h3>${prosCons(describe(BLESSINGS[w.blessing].fx))}`);
	if (ODDITY_BONUSES[w.bonus]) parts.push(`<h3>${ODDITY_BONUSES[w.bonus].label}</h3>${prosCons(describe(ODDITY_BONUSES[w.bonus].fx))}`);
	const pure = pureOf(w.colours);
	parts.push(`<h3>Materials</h3><ul class="pros">${['head', 'haft', 'grip'].map((p) => `<li>${MATERIALS[w.colours[p]].label} ${p}: ${PART_ROLE[p](MATERIALS[w.colours[p]])}</li>`).join('')}</ul>${pure ? `<p>${pureLine(pure)}</p>` : ''}`);
	return parts.join('');
}

function fightNumbers(w) {
	// The weapon's own numbers, before any fighter's knack.
	const s = fightSummary({ ...w, wielder: null });
	const rows = [
		['Damage', s.damage.toFixed(0)],
		['Swings/s', s.perSecond.toFixed(2)],
		['Health', Math.round(s.hp)],
		['Crit', pct(s.crit)],
		['Block', pct(s.block)],
		['Reach', `${s.reach.toFixed(1)} m`],
		['Lasts', s.integrity === Infinity ? '∞' : `${s.integrity} blows`],
		['Dodge', pct(s.dodge)],
	];
	return rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

function renderShowcase(w) {
	const isNew = showcaseMode === 'new';
	$('showcase-back').hidden = isNew;
	const rec = $('record-line');
	rec.hidden = isNew;
	if (!isNew) {
		const wins = w.wins || 0, losses = w.losses || 0;
		rec.innerHTML = wins + losses
			? `<span class="rec-w">${wins} ${wins === 1 ? 'win' : 'wins'}</span><span class="rec-l">${losses} ${losses === 1 ? 'loss' : 'losses'}</span><span class="rec-rate">${Math.round((100 * wins) / (wins + losses))}% won</span>`
			: '<span class="rec-none">No duels yet</span>';
	}
	// Inspecting: just the back arrow up top; the name says what this is.
	$('showcase-title').textContent = isNew ? 'Behold' : '';
	$('showcase-title').hidden = !isNew;
	$('showcase-type').textContent = kindLabel(w);
	setRarityBadge($('showcase-rarity'), w);
	// An oddity's name is its own: shown, never edited.
	$('name-field').hidden = !isNew || !!w.oddity;
	$('showcase-name').hidden = isNew && !w.oddity;
	$('showcase-name').textContent = w.name;
	$('showcase-new').hidden = !isNew;
	$('showcase-inspect').hidden = isNew;
	$('kit').innerHTML = kitChips(w);
	$('fight-numbers').innerHTML = fightNumbers(w);
	$('kit-details').innerHTML = kitDetails(w) + (isNew ? '' : `<h3>Record</h3><p>${w.wins || 0} wins, ${w.losses || 0} losses</p>`);
	mount3d($('showcase-stage'), showcaseView, () => current === 'showcase' && showcaseView.setWeapon(w), $('showcase-fallback'));
}

function goShowcase() {
	showcaseMode = 'new';
	if (!draft.name) draft.name = randomName(draft.type, draft.trait);
	show('showcase');
	$('name').value = draft.name;
	renderShowcase(draft);
}

function inspect(id) {
	const rec = store.data.weapons.find((w) => w.id === id);
	if (!rec) return;
	showcaseMode = 'inspect';
	inspectId = id;
	show('showcase');
	renderShowcase(hydrate(rec));
}

$('name').addEventListener('input', (e) => {
	draft.name = e.target.value;
	draft.customName = true;
});

function saveDraft() {
	// Never a second copy of a relic: the one already owned stands.
	const have = draft.oddity && ownedRelic(draft.oddity);
	if (have && have.id !== draft.id) return have;
	draft.name = draft.oddity ? ODDITIES[draft.oddity].name : ($('name').value || '').trim() || randomName(draft.type, draft.trait);
	const rec = {
		id: draft.id || `w${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
		name: draft.name, type: draft.type, outline: draft.outline, grip: draft.grip,
		ring: draft.ring, mirror: draft.mirror, sheet: draft.sheet, colours: draft.colours, bands: draft.bands,
		trait: draft.trait, strength: draft.strength, rarity: draft.rarity, bonus: draft.bonus, blessing: draft.blessing, blesser: draft.blesser || null, wielder: null,
		oddity: draft.oddity || null,
		wins: draft.wins || 0, losses: draft.losses || 0, created: draft.created || Date.now(),
	};
	draft.id = rec.id;
	draft.created = rec.created;
	const list = store.data.weapons;
	const i = list.findIndex((w) => w.id === rec.id);
	if (i >= 0) list[i] = { ...list[i], ...rec, wins: list[i].wins, losses: list[i].losses };
	else list.push(rec);
	store.save();
	return list.find((w) => w.id === rec.id);
}

// -------------------------------------------------------------- arena ---

let fight = null;
let fightRaf = 0;
let duel = null; // { playerId, foe, player, opp, wielder }

// ---- challengers: a fighter you can see, carrying a weapon you can't ----
// Each carries one of the house's weapons or one you forged yourself
// (never the one you're bringing). Nothing about it shows until the arena.
let roster = null; // { forId, list }
function challengerWeapon(source, wielder) {
	const rec = source.armory && store.data.weapons.find((x) => x.id === source.armory);
	if (rec) return hydrate({ ...rec, wielder });
	return { ...presetWeapon(source.preset || pick(Object.keys(PRESETS))), wielder };
}
function makeRoster(w, n = 4) {
	const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
	const yours = shuffle(store.data.weapons.filter((x) => x.id !== w.id).map((x) => ({ armory: x.id })));
	const house = shuffle(Object.keys(PRESETS).map((key) => ({ preset: key })));
	// About half from your own armory, when you have enough.
	const pool = [...yours.slice(0, Math.ceil(n / 2)), ...house];
	const picks = shuffle(pool.slice(0, n));
	const fighters = shuffle([...WIELDER_KEYS]);
	return { forId: w.id, list: picks.map((source, i) => {
		const wielder = fighters[i % fighters.length];
		return { id: `c${i}`, wielder, source, weapon: challengerWeapon(source, wielder) };
	}) };
}
function rosterFor(w) {
	if (!roster || roster.forId !== w.id) roster = makeRoster(w);
	return roster.list;
}

async function startDuel(playerRec, foe, wielder = playerRec.wielder) {
	foe = foe || pick(rosterFor(playerRec));
	const player = hydrate({ ...playerRec, wielder });
	const opp = foe.weapon;
	duel = { playerId: playerRec.id, foe, player, opp, wielder };
	show('arena');
	$('hp-name-0').textContent = player.name;
	// The challenger's weapon is sealed until they draw it.
	$('hp-name-1').textContent = WIELDERS[foe.wielder]?.label || '???';
	$('log').innerHTML = '';
	$('bursts').innerHTML = '';
	const who = (w) => `${WIELDERS[w.wielder]?.role || 'Someone'}${w.trait ? ` · ${TRAITS[w.trait].label}` : ''}`;
	$('arena-kit').textContent = `${who(player)}  vs  ${WIELDERS[foe.wielder]?.role || 'Challenger'} · ?`;
	fight = createFight(player, opp, Date.now() & 0xffffff);
	updateHud();
	sfx.preload([...ARENA_SOUNDS, 'music-victory']);
	sfx.loop('crowd-ambience', { volume: 0.32 });
	// A colosseum or a temple courtyard, turn and turn about.
	arenaTurn = (arenaTurn + 1) % ARENA_KINDS.length;
	const ok = await mount3d($('arena-stage'), arenaView, () => arenaView.setFighters(player, opp, fight, ARENA_KINDS[arenaTurn]));
	if (current !== 'arena') return;
	if (!ok) logLine({ icon: '·', text: '3D unavailable: following the fight by ear' }, -1);
	await reveal(foe);
	if (current !== 'arena') return;
	$('hp-name-1').textContent = opp.name;
	$('arena-kit').textContent = `${who(player)}  vs  ${who(opp)}`;
	await countdown();
	if (current !== 'arena') return;
	runFight();
}

// The challenger draws: their weapon's name, type and whose forge it came from.
async function reveal(foe) {
	const el = $('countdown');
	const w = foe.weapon;
	const yours = !!foe.source.armory;
	el.classList.add('is-reveal');
	el.innerHTML = `<span class="reveal-card"><small>${esc(WIELDERS[foe.wielder].label)} draws</small><b></b><em>${esc(kindLabel(w))}${w.trait ? ` · ${esc(TRAITS[w.trait].label)}` : ''}${yours ? ' · one of yours!' : ''}</em></span>`;
	el.querySelector('b').textContent = w.name;
	sfx.play('clash', { volume: 0.5, rate: 0.8 });
	await new Promise((r) => setTimeout(r, reducedMotion() ? 900 : 1700));
	el.classList.remove('is-reveal');
	el.textContent = '';
}

async function countdown() {
	const el = $('countdown');
	const steps = reducedMotion() ? ['Fight!'] : ['3', '2', '1', 'Fight!'];
	for (const s of steps) {
		if (current !== 'arena') return;
		el.textContent = s;
		await new Promise((r) => setTimeout(r, s === 'Fight!' ? 500 : 600));
	}
	el.textContent = '';
}

function runFight() {
	let last = performance.now();
	let acc = 0;
	const STEP = 1 / 60;
	const names = [duel.player.name, duel.opp.name];
	const loop = (now) => {
		if (!fight) return;
		acc += Math.min(0.1, (now - last) / 1000);
		last = now;
		// Hit-stop: the duel pauses for a few frames when a blow lands.
		if (arenaView?.frozen()) acc = 0;
		while (acc >= STEP && !fight.over && !arenaView?.frozen()) {
			acc -= STEP;
			for (const e of stepFight(fight, STEP)) onFightEvent(e, names);
		}
		updateHud();
		if (fight.over) {
			const won = fight.winner === 0;
			const f = fight;
			fight = null;
			// The finishing blow plays out in slow motion.
			if (stage && !reducedMotion()) stage.timeScale = 0.3;
			setTimeout(() => current === 'arena' && endFight(won, f), reducedMotion() ? 500 : 1900);
			return;
		}
		fightRaf = requestAnimationFrame(loop);
	};
	fightRaf = requestAnimationFrame(loop);
}

// ------------------------------------------------------------- sound ---

const ARENA_SOUNDS = ['swing', 'clash', 'parry', 'thud', 'slice', 'chop', 'crowd-ambience', 'crowd-roar'];
const BLADED = new Set(['sword', 'axe', 'spear', 'scythe']);
// What the arena hears: blades whoosh, ring off each other, bite or thud.
function arenaSound(kind, { type, shot } = {}) {
	const sharp = BLADED.has(type);
	if (kind === 'swing') sfx.play('swing', { volume: 0.45, rate: type === 'blunt' ? 0.8 : type === 'staff' ? 0.9 : 1.05 });
	else if (kind === 'shot') {
		// Loosing: a fast whoosh for arrows and bolts, a sharp crack for guns.
		if (shot === 'bullet') sfx.play('chop', { volume: 0.8, rate: 1.6 });
		else sfx.play('swing', { volume: 0.5, rate: shot === 'arrow' ? 1.5 : 1.2 });
	}
	else if (kind === 'block') sfx.play('clash', { volume: 0.75 });
	else if (kind === 'parry') {
		sfx.play('parry', { volume: 0.95 });
		sfx.play('crowd-roar', { volume: 0.22, delay: 0.1 });
	} else if (kind === 'hit' || kind === 'crit') {
		const big = kind === 'crit';
		if (sharp) sfx.play(type === 'axe' ? 'chop' : 'slice', { volume: big ? 0.9 : 0.7 });
		sfx.play('thud', { volume: sharp ? (big ? 0.6 : 0.35) : big ? 1 : 0.8, rate: type === 'blunt' ? 0.85 : 1 });
		if (big) sfx.play('crowd-roar', { volume: 0.3 });
	} else if (kind === 'ko') sfx.play('crowd-roar', { volume: 0.6 });
	else if (kind === 'dodge') sfx.play('swing', { volume: 0.35, rate: 1.4 });
	else if (kind === 'flash') {
		// A crit: the arena window flashes white for a moment.
		const st = $('arena-stage');
		st.classList.remove('is-flash');
		void st.offsetWidth;
		st.classList.add('is-flash');
	}
}

// Music has its own mute, remembered too.
sfx.onMusicMuteChange((muted) => {
	for (const b of document.querySelectorAll('[data-action="mute-music"]')) {
		b.setAttribute('aria-pressed', String(muted));
		b.setAttribute('aria-label', muted ? 'Turn music on' : 'Mute music');
	}
});
// One mute for the game's sounds, remembered; every sound button shows it.
sfx.onMuteChange((muted) => {
	for (const b of document.querySelectorAll('[data-action="mute"]')) {
		b.setAttribute('aria-pressed', String(muted));
		b.setAttribute('aria-label', muted ? 'Turn sound on' : 'Mute sound');
	}
});

function stopFight() {
	cancelAnimationFrame(fightRaf);
	fight = null;
	if (stage) stage.timeScale = 1;
}

function logLine({ icon, text }, side, crit = false) {
	const li = document.createElement('li');
	li.className = `log-line${crit ? ' is-crit' : ''}`;
	li.dataset.side = String(side);
	// Numbers in the handwritten red.
	li.innerHTML = `<span class="log-icon" aria-hidden="true">${icon}</span><span>${esc(text).replace(/(&#\d+;)|(\d+)/g, (m, entity, n) => entity || `<b>${n}</b>`)}</span>`;
	const log = $('log');
	log.appendChild(li);
	while (log.children.length > 5) log.firstChild.remove();
}

function onFightEvent(e, names) {
	if (stage?.view === arenaView) arenaView.event(e);
	const side = e.kind === 'hit' || e.kind === 'poke' ? e.by : e.kind === 'miss' ? (e.dodged ? 1 - e.by : e.by) : e.kind === 'status' || e.kind === 'parry' ? e.on : -1;
	if (e.kind === 'shot') return; // the arena shows it flying; the hit gets the line
	if (e.kind !== 'miss' || Math.random() < 0.5) logLine(describeEvent(e, names), side, e.kind === 'hit' && e.crit);
	const box = $('bursts');
	const r = box.getBoundingClientRect();
	const at = (s) => (arenaView && stage?.view === arenaView ? arenaView.project(s, r.width, r.height) : { x: r.width * (s ? 0.72 : 0.28), y: r.height * 0.35 });
	const pop = (cls, text, s, dy = 0) => {
		const p = at(s);
		const el = document.createElement('div');
		el.className = cls;
		el.textContent = text;
		// Inside the arena window: big comic words near an edge are pulled in
		// so they're never cut off (they're centred on their point).
		box.appendChild(el);
		const hw = el.offsetWidth / 2 + 6, hh = el.offsetHeight / 2 + 6;
		el.style.left = `${Math.min(r.width - hw, Math.max(hw, p.x))}px`;
		el.style.top = `${Math.min(r.height - hh, Math.max(hh, p.y + dy))}px`;
		el.style.setProperty('--tilt', `${(Math.random() * 16 - 8).toFixed(1)}deg`);
		setTimeout(() => el.remove(), 1000);
	};
	if (e.kind === 'hit') {
		const target = 1 - e.by;
		// A signature move shouts its own name, biggest of all.
		pop(`burst${e.sig ? ' is-crit is-signature' : e.crit ? ' is-crit' : ''}`, e.sig ? e.verb : e.crit ? `${e.verb.replace('!', '')}!!` : e.blocked ? 'CLANG!' : e.verb, target, -30);
	} else if (e.kind === 'parry') {
		pop('burst is-parry', 'PARRY!', e.on, -30);
		pop('damage is-status', 'thrown off', e.by, 40);
	} else if (e.kind === 'status' && e.status === 'cracked') {
		pop('burst is-crack', 'CRACK!', e.on, -10);
		arenaView?.crack(e.on);
	} else if (e.kind === 'status') {
		pop('damage is-status', e.status === 'chilled' ? `chill ${e.stacks}/3` : e.status, e.on, 70);
	} else if (e.kind === 'miss') {
		pop('damage is-status', e.dodged ? 'dodge' : 'whiff', 1 - e.by, 20);
	}
}

function statusText(f) {
	if (f.frozen > 0) return 'frozen!';
	const bits = f.cracked ? ['cracked'] : [];
	if (f.burn > 0) bits.push('burning');
	if (f.venom > 0) bits.push(`poison ×${f.venom}`);
	if (f.frost > 0) bits.push(`chill ${f.frost}/3`);
	return bits.join(' · ');
}

function updateHud() {
	const f = (fight || arenaView?.fight)?.f;
	if (!f) return;
	for (let i = 0; i < 2; i++) {
		$(`hp-${i}`).style.width = `${(100 * f[i].hp) / f[i].maxHp}%`;
		$(`wear-${i}`).style.width = f[i].maxIntegrity === Infinity ? '100%' : `${(100 * f[i].integrity) / (f[i].maxIntegrity || 1)}%`;
		$(`status-${i}`).textContent = statusText(f[i]);
	}
}

let lastCard = null;

async function endFight(won, f) {
	if (stage) stage.timeScale = 1;
	if (won) sfx.play('music-victory', { volume: 0.35, detune: 0, bus: 'music' });
	roster = null; // fresh challengers after every duel
	const rec = store.data.weapons.find((w) => w.id === duel.playerId);
	if (rec) {
		if (won) rec.wins = (rec.wins || 0) + 1;
		else rec.losses = (rec.losses || 0) + 1;
	}
	if (won) store.data.wins++;
	else store.data.losses++;
	store.save();
	const scr = document.querySelector('[data-screen="result"]');
	scr.classList.toggle('is-loss', !won);
	show('result');
	// Thump the stamp down again each time.
	const stampEl = $('result-stamp');
	stampEl.style.animation = 'none';
	void stampEl.getBoundingClientRect();
	stampEl.style.animation = '';
	$('result-title').textContent = won ? 'Victory' : 'Defeated';
	const hpLeft = Math.round(f.f[0].hp);
	$('result-note').textContent = won
		? `${duel.player.name} wins with ${hpLeft} hp to spare in ${Math.round(f.time)} s.`
		: `${duel.opp.name} got you this time. ${Math.round(f.time)} s of bravery.`;
	$('card-img').removeAttribute('src');
	const weapon = { ...duel.player, ...(rec || {}) };
	let snap = null;
	if (await threeReady) {
		try { snap = stage.snapshot(weapon); } catch (err) { console.warn(err); }
	}
	lastCard = await drawCard(weapon, snap, { result: won ? 'win' : 'loss' });
	$('card-img').src = lastCard.toDataURL('image/png');
}

// ------------------------------------------------------------- armory ---

let duelWeaponId = null;
const ARENA_KINDS = ['colosseum', 'temple'];
let arenaTurn = Math.floor(Math.random() * ARENA_KINDS.length);

// The relic a repeat discovery led to: its card is scrolled to and flashed.
let armoryFocus = null;
function renderArmory() {
	const list = $('armory');
	const weapons = [...store.data.weapons].reverse();
	$('armory-empty').hidden = weapons.length > 0;
	$('armory-hint').hidden = weapons.length === 0;
	list.innerHTML = '';
	for (const w of weapons) {
		const li = document.createElement('li');
		// A relic's card is framed in gold and its stamp glows.
		li.className = `ink-box armory-item${w.oddity ? ' is-relic' : ''}`;
		if (w.oddity && w.oddity === armoryFocus) li.classList.add('is-found');
		li.tabIndex = 0;
		li.setAttribute('role', 'button');
		li.setAttribute('aria-label', `Inspect ${w.name}`);
		// Grade in the corner; then name, type, power, blessing and record.
		// Sharing lives on the weapon's own page.
		const t = TRAITS[w.trait], bl = BLESSINGS[w.blessing];
		li.innerHTML = `
			<span class="rarity-badge armory-rarity" hidden></span>
			<svg class="thumb" viewBox="0 0 100 100" aria-hidden="true"><path d="${outlinePath(w.outline)}" /></svg>
			<p class="weapon-name"></p>
			<p class="armory-type">${esc(kindLabel(w))}</p>
			<p class="armory-kit">${t ? `<span class="armory-power" style="--chip:${t.colour}">${esc(t.label)}</span>` : '<span class="armory-none">No power</span>'}${bl ? `<span class="armory-bless">${blessingIcon(w.blessing)}${esc(bl.label)}</span>` : ''}</p>
			<p class="armory-record"><span class="rec-w">${w.wins || 0}W</span> <span class="rec-l">${w.losses || 0}L</span></p>`;
		li.querySelector('.weapon-name').textContent = w.name;
		setRarityBadge(li.querySelector('.armory-rarity'), w);
		li.addEventListener('click', () => inspect(w.id));
		li.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), inspect(w.id)));
		list.appendChild(li);
	}
}

// ---- share: any saved weapon's card, from the armory or its inspector ----

let shareCard = null, shareName = 'weapon';
async function openShare(rec) {
	const dlg = $('share-modal');
	const w = hydrate(rec);
	shareName = w.name || 'weapon';
	$('share-img').removeAttribute('src');
	dlg.showModal();
	let snap = null;
	if (await threeReady) {
		try { snap = stage.snapshot(w); } catch (err) { console.warn(err); }
	}
	shareCard = await drawCard(w, snap);
	$('share-img').src = shareCard.toDataURL('image/png');
	$('share-img').alt = `The card for ${shareName}`;
}
$('share-modal').addEventListener('click', (e) => { if (e.target === $('share-modal')) $('share-modal').close(); });

function confirmDelete(w, after) {
	const dlg = $('confirm');
	$('confirm-text').textContent = `Melt down “${w.name}”? Its record goes with it. This can't be undone.`;
	dlg.returnValue = '';
	dlg.onclose = () => {
		if (dlg.returnValue !== 'ok') return;
		store.data.weapons = store.data.weapons.filter((x) => x.id !== w.id);
		if (duelWeaponId === w.id) duelWeaponId = null;
		store.save();
		after?.();
	};
	dlg.showModal();
}

// -------------------------------------------------------------- duels ---

function duelWeapon() {
	return store.data.weapons.find((w) => w.id === duelWeaponId) || latestWeapon();
}

function renderDuels() {
	const w = duelWeapon();
	$('duel-weapon').textContent = w ? w.name : 'nothing yet';
	const list = $('opponents');
	list.innerHTML = '';
	if (!w) {
		const li = document.createElement('li');
		li.innerHTML = '<button class="btn btn-primary btn-big">Draw your first weapon</button>';
		li.querySelector('button').addEventListener('click', () => show('draw'));
		list.appendChild(li);
		return;
	}
	// Challengers: the fighter is known, the weapon sealed, grade and all,
	// so nobody can steer round the hard ones.
	for (const c of rosterFor(w)) {
		const F = WIELDERS[c.wielder];
		const li = document.createElement('li');
		li.className = 'ink-box opponent challenger';
		li.innerHTML = `
			<span class="choice-icon challenger-icon" style="--icon-bg:${F.look.body}">${F.role[0]}</span>
			<div><p class="weapon-name">${esc(F.label)}</p><p class="weapon-meta">${esc(F.role)}</p>
			<p class="sealed"><span class="sealed-thumb" aria-hidden="true">?</span><span>weapon sealed${c.source.armory ? ' · forged by you' : ''}</span></p></div>
			<button class="btn btn-small btn-primary">Fight</button>`;
		li.querySelector('button').addEventListener('click', () => chooseFighter(w, c, 'duels'));
		list.appendChild(li);
	}
}

// -------------------------------------------------------------- smith ---

function renderSmith() {
	const d = store.data;
	const counts = {};
	for (const w of d.weapons) counts[w.type] = (counts[w.type] || 0) + 1;
	const fav = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
	const rows = [
		['Forged', d.weapons.length],
		['Favourite', fav ? TYPES[fav[0]].label : '—'],
		['Duels won', d.wins || 0],
		['Duels lost', d.losses || 0],
	];
	// The same stat tiles as the weapon page.
	$('smith-stats').innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(String(v))}</dd></div>`).join('');
}

// ------------------------------------------------------------ actions ---

const actions = {
	home: () => show('home'),
	tab: (el) => show(el.dataset.tab),
	draw: () => show('draw'),
	redraw: () => resetStroke(),
	read: () => goRead(),
	forge: () => {
		if (!ownedRelic(draft?.oddity)) return draft?.oddity ? goShowcase() : goForge();
		armoryFocus = draft.oddity;
		show('armory');
		requestAnimationFrame(() => document.querySelector('.armory-item.is-found')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
		setTimeout(() => (armoryFocus = null), 0);
	},
	'back-read': () => { renderRead(); show('read'); },
	'draw-info': () => toggleInfo(),
	empower: () => goEmpower('quench'),
	step: (el) => { draft.step = el.dataset.step; renderEmpower(); },
	'step-back': () => {
		const i = STEPS.indexOf(draft.step);
		if (i === 0) goForge();
		else { draft.step = STEPS[i - 1]; renderEmpower(); }
	},
	'step-next': () => {
		const i = STEPS.indexOf(draft.step);
		if (i === STEPS.length - 1) goShowcase();
		else { draft.step = STEPS[i + 1]; renderEmpower(); }
	},
	'quench-close': () => closeQuenchModal(),
	'power-badge': () => draft.trait && openQuenchModal(),
	'forge-guide': () => $('forge-guide').showModal(),
	'note-info': () => {
		noteInfo = !noteInfo;
		renderSwatches();
	},
	'quench-go': () => quench(benchLiquid),
	zoom: (el) => showcaseView?.setZoom(showcaseView.zoom * (el.dataset.zoom === 'in' ? 0.85 : 1.18)),
	'wielder-prev': () => turnCarousel(-1),
	'wielder-next': () => turnCarousel(1),
	dice: () => {
		draft.name = randomName(draft.type, draft.trait);
		draft.customName = false;
		$('name').value = draft.name;
	},
	save: () => {
		saveDraft();
		show('armory');
	},
	'save-fight': () => chooseFighter(saveDraft(), null, 'showcase'),
	'quick-duel': () => {
		const w = latestWeapon();
		if (w) chooseFighter(w, null, 'home');
		else show('draw');
	},
	'fighter-back': () => {
		const back = pending?.back || 'home';
		pending = null;
		if (back === 'showcase') show('showcase');
		else if (back === 'inspect' && inspectId) inspect(inspectId);
		else show(back);
	},
	'fighter-go': () => {
		if (!pending) return;
		store.data.lastFighter = pending.key;
		store.save();
		const { rec, foe, key } = pending;
		startDuel(rec, foe, key);
	},
	melt: () => {
		const w = store.data.weapons.find((x) => x.id === inspectId);
		if (w) confirmDelete(w, () => show('armory'));
	},
	'inspect-duel': () => {
		duelWeaponId = inspectId;
		show('duels');
	},
	forfeit: () => show('home'),
	mute: () => sfx.setMuted(!sfx.isMuted()),
	'mute-music': () => sfx.setMusicMuted(!sfx.isMusicMuted()),
	rematch: () => {
		const rec = store.data.weapons.find((w) => w.id === duel?.playerId);
		if (rec) startDuel(rec, duel.foe, duel.wielder);
		else show('home');
	},
	'inspect-share': () => {
		const rec = store.data.weapons.find((w) => w.id === inspectId);
		if (rec) openShare(rec);
	},
	'share-close': () => $('share-modal').close(),
	'share-card': async () => {
		if (!shareCard) return;
		const slug = shareName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
		await shareCanvas(shareCard, `onecraft-${slug || 'weapon'}.png`);
	},
	share: async () => {
		if (!lastCard) return;
		const slug = (duel?.player.name || 'weapon').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
		await shareCanvas(lastCard, `onecraft-${slug || 'weapon'}.png`);
	},
	'intro-done': () => stopIntro(),
	'replay-intro': () => {
		store.data.introSeen = false;
		store.save();
		show('draw');
	},
};

document.addEventListener('click', (e) => {
	const el = e.target.closest('[data-action]');
	if (!el || el.disabled) return;
	actions[el.dataset.action]?.(el);
});

// --------------------------------------------------------------- boot ---

store.load();
show('home');
