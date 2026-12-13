// Infinity Craft — app shell: screens, the drawing sheet, forge, empower,
// showcase, arena and armory. Shape maths lives in infinity-craft-shape.js,
// rules in infinity-craft-rules.js, and three.js only in infinity-craft-3d.js
// (loaded lazily so the 2D game still works if WebGL or the CDN is missing).

import { TYPES, readWeapon, mirrorOutline, closeStroke, rate, dist, physicalStats, pxPerMFor } from './infinity-craft-shape.js';
import {
	MATERIALS, DEFAULT_COLOURS, TRAITS, LIQUIDS, RARITY, MAX_REQUENCH, ODDITY_BONUSES, BLESSINGS, WIELDERS,
	rollQuench, quenchOdds, offerBlessings, rollOddityBonus, randomName, dailyPrompt, weaponFromOutline, presetWeapon,
	createFight, stepFight, describeEvent, describe, traitFx, fightSummary, pick,
} from './infinity-craft-rules.js';
import { PRESETS, PRESET_GRIP, SHEET, swordOutline } from './infinity-craft-presets.js';
import { drawOutline, outlinePath, drawCard, shareCanvas } from './infinity-craft-card.js';

const $ = (name) => document.querySelector(`[data-bind="${name}"]`);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');
const pct = (x) => `${Math.round(x * 100)}%`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const RING_R = 34;
const C = { ink: '#1B140F', red: '#C8442A', blue: '#2F4BA0', muted: '#5E5245', sheet: '#F8F0DE' };

// ------------------------------------------------------------ storage ---

const STORE_KEY = 'infinityCraft.v1';
const store = {
	data: { weapons: [], introSeen: false, wins: 0, losses: 0 },
	load() {
		try {
			const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
			if (raw && Array.isArray(raw.weapons)) this.data = { ...this.data, ...raw };
		} catch { /* corrupt or blocked storage: start fresh */ }
	},
	save() {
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
const threeReady = import('./infinity-craft-3d.js')
	.then((mod) => {
		stage = new mod.Stage();
		forgeView = new mod.WeaponView({ onPartTap: selectPart });
		showcaseView = new mod.WeaponView({ ambient: true, pedestal: true });
		arenaView = new mod.ArenaView();
		return true;
	})
	.catch((err) => {
		console.warn('Infinity Craft: 3D unavailable', err);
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
	current = name;
	for (const s of document.querySelectorAll('.screen')) s.hidden = s.dataset.screen !== name;
	const tabs = $('tabs');
	tabs.hidden = !TAB_SCREENS.includes(name);
	for (const b of tabs.querySelectorAll('button')) {
		if (b.dataset.tab === name) b.setAttribute('aria-current', 'page');
		else b.removeAttribute('aria-current');
	}
	if (stage && !['forge', 'arena', 'showcase'].includes(name)) stage.unmount();
	document.querySelector(`[data-screen="${name}"]`).scrollTop = 0;
	({ home: renderHome, armory: renderArmory, duels: renderDuels, smith: renderSmith, draw: enterDraw }[name])?.();
}

// --------------------------------------------------------------- home ---

function latestWeapon() {
	const w = store.data.weapons;
	return w.length ? w[w.length - 1] : null;
}

const metaLine = (w) => `${TYPES[w.type].label}${w.trait ? ' · ' + TRAITS[w.trait].label : ''}${WIELDERS[w.wielder] ? ' · ' + WIELDERS[w.wielder].role : ''}`;

function renderHome() {
	$('prompt').textContent = dailyPrompt();
	const w = latestWeapon();
	$('latest').hidden = !w;
	if (w) {
		$('latest-path').setAttribute('d', outlinePath(w.outline));
		$('latest-name').textContent = w.name;
		$('latest-meta').textContent = `${metaLine(w)} · ${w.wins || 0}W–${w.losses || 0}L`;
	}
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
	const r = readWeapon(outline, draw.ring);
	if (r.error) {
		$('guess').textContent = r.error === 'grip' ? 'through the hand…' : 'hmm…';
		return;
	}
	const label = TYPES[r.type].label.toLowerCase();
	const s = draw.stroke;
	const sure = draw.mirror || dist(s[0], s[s.length - 1]) < maxGap();
	$('guess').textContent = sure ? `${article(label)} ${label}!` : `hmm… ${article(label)} ${label}?`;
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
	const r = readWeapon(draw.outline, draw.ring);
	draw.result = r;
	document.querySelector('[data-action="read"]').disabled = !!r.error;
	ringEl.classList.toggle('is-missed', r.error === 'grip');
	if (r.error === 'grip') {
		hint("The hand can't reach it!", [
			redrawAction,
			['Move the hand', () => { $('hint').hidden = true; ringEl.focus(); }],
		]);
	} else if (r.error === 'tangled') {
		hint('Too tangled for the anvil. Try a cleaner outline with fewer crossings.', [redrawAction]);
	} else if (r.error) {
		hint('A bit small to hold. Draw it bigger!', [redrawAction]);
	} else {
		$('hint').hidden = true;
		const label = TYPES[r.type].label.toLowerCase();
		$('guess').textContent = `${article(label)} ${label}!`;
		showDots(r);
	}
	renderSheet();
}

// Hand ring: drag it anywhere; re-reads the shape when dropped.
let ringDrag = null;
ringEl.addEventListener('pointerdown', (e) => {
	e.preventDefault();
	e.stopPropagation();
	stopIntro();
	ringEl.setPointerCapture(e.pointerId);
	ringDrag = { dx: e.clientX - draw.ring.x, dy: e.clientY - draw.ring.y };
});
ringEl.addEventListener('pointermove', (e) => {
	if (!ringDrag) return;
	draw.ring.x = Math.min(draw.w - 20, Math.max(20, e.clientX - ringDrag.dx));
	draw.ring.y = Math.min(draw.h - 20, Math.max(20, e.clientY - ringDrag.dy));
	draw.ringPlaced = true;
	placeRing();
});
const ringUp = () => {
	if (!ringDrag) return;
	ringDrag = null;
	evaluate();
};
ringEl.addEventListener('pointerup', ringUp);
ringEl.addEventListener('pointercancel', ringUp);
ringEl.addEventListener('keydown', (e) => {
	const step = e.shiftKey ? 24 : 8;
	const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
	if (!d) return;
	e.preventDefault();
	draw.ring.x = Math.min(draw.w - 20, Math.max(20, draw.ring.x + d[0]));
	draw.ring.y = Math.min(draw.h - 20, Math.max(20, draw.ring.y + d[1]));
	draw.ringPlaced = true;
	placeRing();
	evaluate();
});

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
		trait: null, rarity: 'common', bonus: null, liquid: null, quenches: 0, used: {},
		blessing: null, offers: null, wielder: null, step: 'quench',
		name: '', customName: false, wins: 0, losses: 0,
	};
	if (draft.type === 'oddity') draft.bonus = rollOddityBonus();
	refreshDraft();
	renderRead();
	show('read');
}

function refreshDraft() {
	const w = weaponFromOutline(draft.outline, draft.grip, draft);
	draft.stats = w.stats;
	draft.analysis = w.analysis;
	draft.pxPerM = w.pxPerM;
}

function renderRead() {
	const label = TYPES[draft.type].label;
	$('read-type').textContent = `${article(label)} ${label}`;
	const cv = $('read-canvas');
	const c = cv.getContext('2d');
	c.clearRect(0, 0, cv.width, cv.height);
	drawOutline(c, draft.outline, { x: 20, y: 20, w: cv.width - 40, h: cv.height - 40 }, { line: 8, grip: draft.grip });
	const odd = draft.type === 'oddity';
	$('read-seal').hidden = !odd;
	const st = draft.stats;
	$('read-note').textContent = odd
		? `never seen anything like it. bonus: ${ODDITY_BONUSES[draft.bonus].label.toLowerCase()}!`
		: `${TYPES[draft.type].style.toLowerCase()} · ${st.mass.toFixed(1)} kg · ${st.reach.toFixed(2)} m reach`;
	const chips = $('read-chips');
	chips.innerHTML = '';
	for (const alt of draft.ranked.filter((x) => x.type !== draft.type).slice(0, 2)) {
		const b = document.createElement('button');
		b.className = 'chip';
		b.textContent = TYPES[alt.type].label;
		b.addEventListener('click', () => {
			draft.type = alt.type;
			if (alt.type === 'oddity' && !draft.bonus) draft.bonus = rollOddityBonus();
			if (alt.type !== 'oddity') draft.bonus = null;
			draft.ranked = [alt, ...draft.ranked.filter((x) => x.type !== alt.type)];
			refreshDraft();
			renderRead();
		});
		chips.appendChild(b);
	}
}

// -------------------------------------------------------------- forge ---

let activePart = 'head';

// What a material does in each part, in words.
const PART_ROLE = {
	head: (m) => `edge ×${m.edge.toFixed(2)}, weight ×${m.density.toFixed(2)}${m.crit ? `, +${pct(m.crit * 0.6)} crit` : ''}`,
	haft: (m) => `durability ×${m.durability.toFixed(2)}, handling ×${m.handling.toFixed(2)}, weight ×${m.density.toFixed(2)}`,
	grip: (m) => `handling ×${m.handling.toFixed(2)}${m.crit ? `, +${pct(m.crit * 0.4)} crit` : ''}, durability ×${m.durability.toFixed(2)}`,
};

function selectPart(part) {
	activePart = part;
	for (const b of document.querySelectorAll('[data-part]')) b.setAttribute('aria-pressed', String(b.dataset.part === part));
	renderSwatches();
}

function renderSwatches() {
	const box = $('swatches');
	box.innerHTML = '';
	for (const [key, m] of Object.entries(MATERIALS)) {
		const b = document.createElement('button');
		b.className = 'swatch';
		b.style.setProperty('--swatch', m.base);
		b.setAttribute('aria-pressed', String(draft.colours[activePart] === key));
		b.setAttribute('aria-label', `${m.label} ${activePart}`);
		b.innerHTML = `<span>${m.label}</span>`;
		b.addEventListener('click', () => {
			draft.colours[activePart] = key;
			forgeView?.setColours(draft.colours);
			refreshDraft();
			renderSwatches();
			renderStats();
		});
		box.appendChild(b);
	}
	const m = MATERIALS[draft.colours[activePart]];
	$('material-note').innerHTML = `<b>${m.label} ${activePart}</b>: ${esc(m.note)} In the ${activePart}: ${PART_ROLE[activePart](m)}. Magic ×${m.magic.toFixed(2)}.`;
}

function renderStats() {
	const st = draft.stats;
	const rows = [
		['Weight', rate(st.mass, 0.5, 8), `${st.mass.toFixed(1)} kg`],
		['Reach', rate(st.reach, 0.4, 1.6), `${st.reach.toFixed(2)} m`],
		['Speed', rate(st.speed, 0.9, 3.4), `${st.speed.toFixed(1)}`],
		['Power', rate(st.power, 7, 22), `${st.power.toFixed(0)} / hit`],
		['Durability', rate(st.durability, 0.5, 1.1), `${pct(0.03 + 0.07 * st.durability)} block`],
		['Magic', rate(st.magic, 0.9, 1.9), `×${st.magic.toFixed(2)}`],
	];
	$('forge-stats').innerHTML = rows
		.map(([k, n, v]) => `<dt>${k}</dt><dd><span class="stat-bar" role="meter" aria-valuemin="1" aria-valuemax="5" aria-valuenow="${n}" aria-label="${k} ${n} of 5"><i style="width:${n * 20}%"></i></span></dd><dd class="stat-num">${v}</dd>`)
		.join('');
}

function goForge() {
	show('forge');
	$('forge-type').textContent = TYPES[draft.type].label.toLowerCase();
	const th = $('forge-thumb');
	const c = th.getContext('2d');
	c.clearRect(0, 0, th.width, th.height);
	drawOutline(c, draft.outline, { x: 4, y: 4, w: th.width - 8, h: th.height - 8 }, { line: 4, hatch: false });
	selectPart('head');
	renderStats();
	mount3d($('forge-stage'), forgeView, () => current === 'forge' && forgeView.setWeapon(draft, { fold: true }), $('forge-fallback'));
}

for (const b of document.querySelectorAll('[data-part]')) b.addEventListener('click', () => selectPart(b.dataset.part));

// ------------------------------------------------------------ empower ---

const STEPS = ['quench', 'blessing', 'wielder'];
const stepDone = (step) => (step === 'quench' ? !!draft.trait : step === 'blessing' ? !!draft.blessing : !!draft.wielder);

function goEmpower(step = draft.step || 'quench') {
	draft.step = step;
	if (!draft.offers) draft.offers = offerBlessings();
	show('empower');
	$('empower-name').textContent = TYPES[draft.type].label.toLowerCase();
	renderEmpower();
}

function renderEmpower(fresh = false) {
	const i = STEPS.indexOf(draft.step);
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
	next.textContent = draft.step === 'wielder' ? 'Behold →' : 'Next →';
	({ quench: () => renderQuench(fresh), blessing: renderBlessings, wielder: renderWielders })[draft.step]();
}

function prosCons({ pros, cons }) {
	return `<ul class="pros">${pros.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>${cons.length ? `<ul class="cons">${cons.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}`;
}

function renderQuench(fresh) {
	const left = 1 + MAX_REQUENCH - draft.quenches;
	$('charges').innerHTML = `Quench charges ${Array.from({ length: 1 + MAX_REQUENCH }, (_, k) => `<span class="charge${k < left ? '' : ' is-spent'}"></span>`).join('')} <span>${
		!draft.trait ? 'First one is free.' : left > 0 ? `${left} re-quench${left === 1 ? '' : 'es'} left. Each one replaces the current power.` : 'All used. This power is final.'
	}</span>`;
	const box = $('liquids');
	box.innerHTML = '';
	for (const [key, l] of Object.entries(LIQUIDS)) {
		const odds = quenchOdds(key, draft.stats);
		const top = Object.entries(odds.traits).sort((a, b) => b[1] - a[1]).slice(0, 3);
		const used = draft.used[key] || 0;
		const b = document.createElement('button');
		b.className = `liquid${draft.liquid === key ? ' is-last' : ''}`;
		b.disabled = left <= 0;
		b.innerHTML = `<span class="flask" style="--liquid:${l.tint};--level:${Math.max(12, 70 - used * 22)}%"></span>${l.label}<span class="note">${l.note}</span>
			<small>${top.map(([t, p]) => `${TRAITS[t].label} ${pct(p)}`).join(' · ')}<br />rare or better ${pct(odds.rarity.rare + odds.rarity.legendary)}</small>`;
		b.setAttribute('aria-label', `${draft.trait ? 'Re-quench' : 'Quench'} in ${l.label}: ${top.map(([t, p]) => `${TRAITS[t].label} ${pct(p)}`).join(', ')}`);
		b.addEventListener('click', () => quench(key, b));
		box.appendChild(b);
	}
	const card = $('trait-card');
	card.hidden = !draft.trait;
	if (!draft.trait) return;
	const t = TRAITS[draft.trait];
	const { fx, potency } = traitFx(draft);
	const r = draft.type === 'oddity' ? '1 of 1' : RARITY[draft.rarity].label;
	card.innerHTML = `
		<div class="wax-seal" style="--seal:${t.colour}">${t.label}<small>${r}</small></div>
		<p class="power-kind">${t.kind} power · ${RARITY[draft.rarity].label}${potency !== 1 ? ` · strength ×${potency.toFixed(2)}` : ''}</p>
		<p class="power-title">${RARITY[draft.rarity].label} ${t.label}</p>
		${prosCons(describe(fx, potency))}
		<p class="power-help">${draft.prevTrait ? `Replaced ${esc(draft.prevTrait)}. ` : ''}Rarity multiplies the strength: Rare ×1.45, Legendary ×2. Your materials' magic (×${draft.stats.magic.toFixed(2)}) raises those odds.</p>`;
	card.classList.toggle('is-fresh', fresh && !reducedMotion());
}

function quench(liquid, btn) {
	if (draft.quenches > MAX_REQUENCH) return;
	if (draft.trait) draft.prevTrait = `${RARITY[draft.rarity].label} ${TRAITS[draft.trait].label}`;
	const q = rollQuench(liquid, draft.stats);
	draft.trait = q.trait;
	draft.rarity = q.rarity;
	draft.liquid = liquid;
	draft.used[liquid] = (draft.used[liquid] || 0) + 1;
	draft.quenches += 1;
	if (!draft.customName) draft.name = '';
	renderEmpower(true);
	if (!reducedMotion()) document.querySelector(`.liquid.is-last`)?.classList.add('is-bubbling');
}

function renderBlessings() {
	const box = $('blessings');
	box.innerHTML = '';
	for (const key of draft.offers) {
		const b = BLESSINGS[key];
		const el = document.createElement('button');
		el.className = 'choice';
		el.setAttribute('aria-pressed', String(draft.blessing === key));
		el.innerHTML = `<span class="choice-icon" style="--icon-bg:${C.red}">${b.icon}</span><p class="choice-title">${b.label}</p>${prosCons(describe(b.fx))}`;
		el.addEventListener('click', () => {
			draft.blessing = key;
			refreshDraft(); // featherweight changes the weight
			renderEmpower();
		});
		box.appendChild(el);
	}
}

function renderWielders() {
	const box = $('wielders');
	box.innerHTML = '';
	for (const [key, w] of Object.entries(WIELDERS)) {
		const el = document.createElement('button');
		el.className = 'choice';
		el.setAttribute('aria-pressed', String(draft.wielder === key));
		el.innerHTML = `<span class="choice-icon" style="--icon-bg:${w.look.body}">${w.role[0]}</span><p class="choice-title">${w.label}</p><p class="choice-sub">${w.role}</p>${prosCons(describe(w.fx))}`;
		el.addEventListener('click', () => {
			draft.wielder = key;
			renderEmpower();
		});
		box.appendChild(el);
	}
}

// ----------------------------------------------------------- showcase ---

let showcaseMode = 'new';
let inspectId = null;

function kitChips(w) {
	const chips = [];
	if (TRAITS[w.trait]) chips.push(`<span class="kit-chip is-trait" style="--chip:${TRAITS[w.trait].colour}">${w.type === 'oddity' ? '1 of 1' : RARITY[w.rarity].label} ${TRAITS[w.trait].label}</span>`);
	if (BLESSINGS[w.blessing]) chips.push(`<span class="kit-chip">${BLESSINGS[w.blessing].icon} ${BLESSINGS[w.blessing].label}</span>`);
	if (WIELDERS[w.wielder]) chips.push(`<span class="kit-chip">${WIELDERS[w.wielder].label} · ${WIELDERS[w.wielder].role}</span>`);
	if (ODDITY_BONUSES[w.bonus]) chips.push(`<span class="kit-chip">✧ ${ODDITY_BONUSES[w.bonus].label}</span>`);
	for (const p of ['head', 'haft', 'grip']) chips.push(`<span class="kit-chip">${MATERIALS[w.colours[p]]?.label || ''} ${p}</span>`);
	return chips.join('');
}

function kitDetails(w) {
	const parts = [];
	if (TRAITS[w.trait]) {
		const { fx, potency } = traitFx(w);
		parts.push(`<h3>${RARITY[w.rarity].label} ${TRAITS[w.trait].label}</h3>${prosCons(describe(fx, potency))}`);
	}
	if (BLESSINGS[w.blessing]) parts.push(`<h3>${BLESSINGS[w.blessing].label}</h3>${prosCons(describe(BLESSINGS[w.blessing].fx))}`);
	if (WIELDERS[w.wielder]) parts.push(`<h3>${WIELDERS[w.wielder].label} the ${WIELDERS[w.wielder].role}</h3>${prosCons(describe(WIELDERS[w.wielder].fx))}`);
	if (ODDITY_BONUSES[w.bonus]) parts.push(`<h3>${ODDITY_BONUSES[w.bonus].label}</h3>${prosCons(describe(ODDITY_BONUSES[w.bonus].fx))}`);
	parts.push(`<h3>Materials</h3><ul class="pros">${['head', 'haft', 'grip'].map((p) => `<li>${MATERIALS[w.colours[p]].label} ${p}: ${PART_ROLE[p](MATERIALS[w.colours[p]])}</li>`).join('')}</ul>`);
	return parts.join('');
}

function fightNumbers(w) {
	const s = fightSummary(w);
	const rows = [
		['Damage', s.damage.toFixed(0)],
		['Swings/s', s.perSecond.toFixed(2)],
		['Health', Math.round(s.hp)],
		['Crit', pct(s.crit)],
		['Block', pct(s.block)],
		['Reach', `${s.reach.toFixed(1)} m`],
	];
	return rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

function renderShowcase(w) {
	const isNew = showcaseMode === 'new';
	$('showcase-title').textContent = isNew ? 'Behold' : 'Armory';
	$('showcase-type').textContent = TYPES[w.type].label.toLowerCase();
	$('name-field').hidden = !isNew;
	$('showcase-name').hidden = isNew;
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
	draft.name = ($('name').value || '').trim() || randomName(draft.type, draft.trait);
	const rec = {
		id: draft.id || `w${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
		name: draft.name, type: draft.type, outline: draft.outline, grip: draft.grip,
		ring: draft.ring, mirror: draft.mirror, sheet: draft.sheet, colours: draft.colours,
		trait: draft.trait, rarity: draft.rarity, bonus: draft.bonus, blessing: draft.blessing, wielder: draft.wielder,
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
let duel = null; // { playerId, oppKey, player, opp }

async function startDuel(playerRec, oppKey) {
	oppKey = oppKey || pick(Object.keys(PRESETS));
	const player = hydrate(playerRec);
	const opp = presetWeapon(oppKey);
	duel = { playerId: playerRec.id, oppKey, player, opp };
	show('arena');
	$('hp-name-0').textContent = player.name;
	$('hp-name-1').textContent = opp.name;
	$('log').innerHTML = '';
	$('bursts').innerHTML = '';
	const who = (w) => `${WIELDERS[w.wielder]?.role || 'Someone'}${w.trait ? ` · ${TRAITS[w.trait].label}` : ''}`;
	$('arena-kit').textContent = `${who(player)}  vs  ${who(opp)}`;
	fight = createFight(player, opp, Date.now() & 0xffffff);
	updateHud();
	const ok = await mount3d($('arena-stage'), arenaView, () => arenaView.setFighters(player, opp, fight));
	if (current !== 'arena') return;
	if (!ok) logLine({ icon: '·', text: '3D unavailable: following the fight by ear' }, -1);
	await countdown();
	if (current !== 'arena') return;
	runFight();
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
		while (acc >= STEP && !fight.over) {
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
	li.innerHTML = `<span class="log-icon" aria-hidden="true">${icon}</span><span>${esc(text).replace(/(\d+)/g, '<b>$1</b>')}</span>`;
	const log = $('log');
	log.appendChild(li);
	while (log.children.length > 5) log.firstChild.remove();
}

function onFightEvent(e, names) {
	const side = e.kind === 'hit' ? e.by : e.kind === 'miss' ? (e.dodged ? 1 - e.by : e.by) : e.kind === 'status' ? e.on : -1;
	if (e.kind !== 'miss' || Math.random() < 0.5) logLine(describeEvent(e, names), side, e.kind === 'hit' && e.crit);
	const box = $('bursts');
	const r = box.getBoundingClientRect();
	const at = (s) => (arenaView && stage?.view === arenaView ? arenaView.project(s, r.width, r.height) : { x: r.width * (s ? 0.72 : 0.28), y: r.height * 0.35 });
	const pop = (cls, text, s, dy = 0) => {
		const p = at(s);
		const el = document.createElement('div');
		el.className = cls;
		el.textContent = text;
		el.style.left = `${p.x}px`;
		el.style.top = `${p.y + dy}px`;
		el.style.setProperty('--tilt', `${(Math.random() * 16 - 8).toFixed(1)}deg`);
		box.appendChild(el);
		setTimeout(() => el.remove(), 1000);
	};
	if (e.kind === 'hit') {
		const target = 1 - e.by;
		pop(`burst${e.crit ? ' is-crit' : ''}`, e.crit ? `${e.verb.replace('!', '')} CRIT!` : e.blocked ? 'BLOCK!' : e.verb, target, -30);
		pop('damage', `-${e.dmg}`, target, 40);
		arenaView?.hit(target);
	} else if (e.kind === 'status') {
		pop('damage is-status', e.status === 'chilled' ? `chill ${e.stacks}/3` : e.status, e.on, 70);
	} else if (e.kind === 'miss') {
		pop('damage is-status', e.dodged ? 'dodge' : 'whiff', 1 - e.by, 20);
	}
}

function statusText(f) {
	if (f.frozen > 0) return 'frozen!';
	const bits = [];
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
		$(`status-${i}`).textContent = statusText(f[i]);
	}
}

let lastCard = null;

async function endFight(won, f) {
	if (stage) stage.timeScale = 1;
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
	// Restart the slash animation each time.
	const path = scr.querySelector('.brush-slash path');
	path.style.animation = 'none';
	void path.getBoundingClientRect();
	path.style.animation = '';
	$('result-title').textContent = won ? 'Victory!' : 'Defeat';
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

function renderArmory() {
	const list = $('armory');
	const weapons = [...store.data.weapons].reverse();
	$('armory-empty').hidden = weapons.length > 0;
	$('armory-hint').hidden = weapons.length === 0;
	list.innerHTML = '';
	for (const w of weapons) {
		const li = document.createElement('li');
		li.className = 'ink-box armory-item';
		li.tabIndex = 0;
		li.setAttribute('role', 'button');
		li.setAttribute('aria-label', `Inspect ${w.name}`);
		li.innerHTML = `
			<svg class="thumb" viewBox="0 0 100 100" aria-hidden="true"><path d="${outlinePath(w.outline)}" /></svg>
			<p class="weapon-name"></p>
			<p class="weapon-meta">${esc(metaLine(w))}<br />${w.wins || 0}W – ${w.losses || 0}L</p>`;
		li.querySelector('.weapon-name').textContent = w.name;
		li.addEventListener('click', () => inspect(w.id));
		li.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), inspect(w.id)));
		list.appendChild(li);
	}
}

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
	for (const [key, p] of Object.entries(PRESETS)) {
		const li = document.createElement('li');
		li.className = 'ink-box opponent';
		li.innerHTML = `
			<svg class="thumb" viewBox="0 0 100 100" aria-hidden="true"><path d="${outlinePath(p.outline())}" /></svg>
			<div><p class="weapon-name">${p.name}</p><p class="weapon-meta">${TYPES[p.type].label} · ${TYPES[p.type].style}</p></div>
			<button class="btn btn-small btn-primary">Fight</button>`;
		li.querySelector('button').addEventListener('click', () => startDuel(w, key));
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
		['Weapons forged', d.weapons.length],
		['Duels won', d.wins || 0],
		['Duels lost', d.losses || 0],
		['Favourite shape', fav ? TYPES[fav[0]].label : '—'],
	];
	$('smith-stats').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
}

// ------------------------------------------------------------ actions ---

const actions = {
	home: () => show('home'),
	tab: (el) => show(el.dataset.tab),
	draw: () => show('draw'),
	redraw: () => resetStroke(),
	read: () => goRead(),
	forge: () => goForge(),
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
	zoom: (el) => showcaseView?.setZoom(showcaseView.zoom * (el.dataset.zoom === 'in' ? 0.85 : 1.18)),
	dice: () => {
		draft.name = randomName(draft.type, draft.trait);
		draft.customName = false;
		$('name').value = draft.name;
	},
	save: () => {
		saveDraft();
		show('armory');
	},
	'save-fight': () => startDuel(saveDraft()),
	'quick-duel': () => {
		const w = latestWeapon();
		if (w) startDuel(w);
		else show('draw');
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
	rematch: () => {
		const rec = store.data.weapons.find((w) => w.id === duel?.playerId);
		if (rec) startDuel(rec, duel.oppKey);
		else show('home');
	},
	share: async () => {
		if (!lastCard) return;
		const slug = (duel?.player.name || 'weapon').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
		await shareCanvas(lastCard, `infinity-craft-${slug || 'weapon'}.png`);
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
