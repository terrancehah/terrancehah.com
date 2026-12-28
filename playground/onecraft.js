// OneCraft — app shell: screens, the drawing sheet, forge, empower,
// showcase, arena and armory. Shape maths lives in onecraft-shape.js,
// rules in onecraft-rules.js, and three.js only in onecraft-3d.js
// (loaded lazily so the 2D game still works if WebGL or the CDN is missing).

import { TYPES, readWeapon, mirrorOutline, closeStroke, rate, dist, physicalStats, pxPerMFor, partBands, clampBands, partAt, partOf, seamLine, seamPaths, partMask, upgradeBands, withLassos, cleanLassos, lassoLoop, loopsAt, loopHitsWeapon, partName, localToSheet, sheetToLocal } from './onecraft-shape.js';
import {
	MATERIALS, ASPECTS, PART_ASPECTS, pureOf, pureText, weaponStats, BLOCK, DEFAULT_COLOURS, TRAITS, TRAIT_BLURB, LIQUIDS, RARITY, MAX_REQUENCH, ODDITY_BONUSES, BLESSINGS, WIELDERS, STRENGTH,
	rollQuench, quenchOdds, offerBlessings, offerBlessers, BLESSERS, rollOddityBonus, randomName, dailyPrompt, weaponFromOutline, hydrateRecord, presetWeapon,
	RULES_VERSION, SIM_DT, createFight, stepFight, describeEvent, describe, traitFx, fightSummary, pick, liquidFor, CROSS, crossFor,
} from './onecraft-rules.js';
import { PRESETS, PRESET_GRIP, SHEET, swordOutline } from './onecraft-presets.js';
import { drawOutline, outlinePath, drawCard, shareCanvas } from './onecraft-card.js';
import * as sfx from './onecraft-audio.js';
import { playCutIn, maskedWord } from './onecraft-cutin.js';
import { finishOf, fightSummary as summaryOf } from './onecraft-summary.js';
import { ODDITIES, matchOddity, nearOddity, oddityScores } from './onecraft-oddities.js';
import * as onlineApi from './onecraft-online.js';
import { visitHint, noteNear } from './onecraft-hints.js';
import { POWER_ICON, BLESSING_ICON, inkIcon } from './onecraft-icons.js';
// `tx` is the translator (the `t` in many scopes below is a trait).
import { t as tx, getLang, setLang, onLangChange, applyStatic, nm, word, describeL, describeEventL, pureTextL, randomNameL } from './onecraft-i18n.js';

const $ = (name) => document.querySelector(`[data-bind="${name}"]`);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');
const pct = (x) => `${Math.round(x * 100)}%`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const RING_R = 34;
const C = { ink: '#1B140F', red: '#B53A22', blue: '#2F4BA0', muted: '#5E5245', sheet: '#F8F0DE' };
// Darker twins of the pale power colours, so their words can be read; the 3D effects keep the bright ones.
const POWER_INK = { lucky: '#8a6414', glass: '#2b6c88', venom: '#497429', swift: '#2a706e' };
const powerInk = (k) => POWER_INK[k] || TRAITS[k].colour;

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

// Saved record → weapon with fresh analysis and stats (one shared implementation in onecraft-rules.js).
const hydrate = hydrateRecord;

// Old copy, now shared:
// // Saved record → weapon with fresh analysis and stats.
// function hydrate(rec) {
// let w = weaponFromOutline(rec.outline, rec.grip, rec);
// // Older weapons: seams become lassos (same parts), and a bow with no
// // seams of its own gets its string found.
// const old = rec.bands;
// if ((old && !old.lassos && isFinite(old.gripEnd) && isFinite(old.headStart)) || (!old && rec.type === 'bow')) {
// try {
// const bands = upgradeBands(w.analysis, old, w.pxPerM, rec.type);
// rec = { ...rec, bands };
// w = weaponFromOutline(rec.outline, rec.grip, rec);
// } catch { /* keep the old seams */ }
// }
// return { ...rec, stats: w.stats, analysis: w.analysis, pxPerM: w.pxPerM };
// }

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
let readRelang = () => {}; // redoes the read screen's words in the current language
let paperFlight = null; // set while a drawing flies from Draw to the smith
let forgeFlight = 0, forgeWaiting = false; // the paper flying into the forge, and a weapon still hidden for it
let threeFailed = false;

// A full-page cinematic wipe: two solid black bars slide in from the top and
// bottom edges until they meet in the middle (a thud), hold for a beat, the
// next page is put behind them (then()), and they slide back out.
function barnDoors(then) {
	const wrap = document.createElement('div');
	wrap.className = 'letterbox-wipe';
	wrap.innerHTML = '<span class="letterbox-bar is-top"></span><span class="letterbox-bar is-bottom"></span>';
	document.body.appendChild(wrap);
	const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
	requestAnimationFrame(() => wrap.classList.add('is-shut'));
	setTimeout(() => {
		sfx.play('thud', { volume: 0.7, rate: 0.8 });
		setTimeout(() => {
			then();
			wrap.classList.remove('is-shut');
			wrap.classList.add('is-open');
			setTimeout(() => wrap.remove(), calm ? 100 : 600);
		}, calm ? 50 : 250);
	}, calm ? 50 : 450);
}
// ------------------------------------------------------- transitions ---

// Something arriving on screen: a short fade and slide. It never fills
// forwards: a leftover transform would trap the full-screen forge stage and
// the sticky bars. (`filter` overrides the showcase's CSS flash on inspect.)
function enter(el, dx = 0, { delay = 0, dy = 0 } = {}) {
	if (!el || reducedMotion()) return;
	el.animate([{ opacity: 0, translate: `${dx}px ${dy}px`, filter: 'none' }, { opacity: 1, translate: '0 0', filter: 'none' }], { duration: 260, delay, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)', fill: 'backwards' });
}

// A flat shade over the game while a scene changes behind it. It lets taps
// through, so the film under it can still be skipped.
function shade(colour) {
	const el = document.createElement('div');
	el.className = 'cine-shade';
	el.style.background = colour;
	document.body.appendChild(el);
	setTimeout(() => el.remove(), 12000); // safety net: never left on screen
	const fade = (to, ms) => new Promise((res) => {
		if (!el.isConnected) { res(); return; }
		const time = reducedMotion() ? 0 : ms;
		el.animate([{ opacity: getComputedStyle(el).opacity }, { opacity: to }], { duration: time, fill: 'forwards' });
		setTimeout(res, time); // a timer, so a hidden tab never hangs
	});
	return { in: (ms) => fade(1, ms), out: (ms) => fade(0, ms).then(() => el.remove()) };
}

// A drawing's points as fractions of the paper the smith holds up: fitted as
// on the read canvas (drawOutline), then as HallView.read puts that on paper.
function onSmithPaper(outline) {
	const xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
	const x0 = Math.min(...xs), y0 = Math.min(...ys);
	const bw = Math.max(...xs) - x0, bh = Math.max(...ys) - y0;
	const s = Math.min(560 / (bw || 1), 720 / (bh || 1)) * 0.9;
	const ox = 20 + (560 - bw * s) / 2 - x0 * s, oy = 20 + (720 - bh * s) / 2 - y0 * s;
	const k = Math.min(260 / 600, 350 / 760);
	return outline.map((p) => ({ x: ((310 - 600 * k) / 2 + (ox + p.x * s) * k) / 310, y: ((400 - 760 * k) / 2 + (oy + p.y * s) * k) / 400 }));
}

// One sheet of paper flying from where it was to where it's going, its ink
// outline reshaping on the way (a → b, fractions of the sheet). to() is asked
// every frame, as the target may move or not be there yet (then fallback).
// Resolves with the canvas, still in place.
function flyPaper({ from, to, a, b, ms, fallback = from }) {
	const el = document.createElement('canvas');
	el.className = 'fly-paper';
	el.setAttribute('aria-hidden', 'true');
	document.body.appendChild(el);
	const g = el.getContext('2d');
	const dpr = Math.min(2, devicePixelRatio || 1);
	const sides = ['left', 'top', 'width', 'height'];
	const mix = (x, y, k) => x + (y - x) * k;
	const t0 = performance.now();
	let aim = null, last = t0;
	const paint = (t, now) => {
		const e = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
		const r = to() || fallback;
		// Glide onto a target that jumps or moves; exact by the end.
		const k = aim ? Math.max(1 - Math.exp(-Math.max(0, now - last) / 90), e ** 3) : 1;
		last = now;
		aim = Object.fromEntries(sides.map((s) => [s, mix(aim?.[s] ?? r[s], r[s], k)]));
		const box = Object.fromEntries(sides.map((s) => [s, mix(from[s], aim[s], e)]));
		const lift = Math.sin(Math.PI * t); // a slight arc and tilt, flat at both ends
		Object.assign(el.style, { left: `${box.left}px`, top: `${box.top - 40 * lift}px`, width: `${box.width}px`, height: `${box.height}px`, rotate: `${5 * lift}deg` });
		const w = el.clientWidth, h = el.clientHeight;
		const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
		if (el.width !== bw || el.height !== bh) { el.width = bw; el.height = bh; }
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, w, h);
		g.beginPath();
		a.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](mix(p.x, b[i].x, e) * w, mix(p.y, b[i].y, e) * h));
		g.closePath();
		g.fillStyle = C.sheet;
		g.fill();
		g.strokeStyle = C.ink;
		g.lineWidth = Math.min(w, h) * 0.016;
		g.lineJoin = 'round';
		g.stroke();
	};
	return new Promise((res) => {
		let done = false, safety = 0;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(safety);
			try { paint(1, performance.now()); } catch (err) { console.warn(err); }
			res(el);
		};
		const tick = (now) => {
			if (done) return;
			const t = Math.min(1, Math.max(0, (now - t0) / ms));
			if (t >= 1 || !el.isConnected) { finish(); return; }
			try { paint(t, now); } catch (err) { console.warn(err); finish(); return; }
			requestAnimationFrame(tick);
		};
		safety = setTimeout(finish, ms + 400); // frames stop in a hidden tab
		tick(t0);
	});
}

// Leaving a screen: no paper stays behind, and the weapon is never left hidden.
function dropPaper() {
	forgeFlight++;
	for (const el of document.querySelectorAll('.fly-paper, .forge-paper')) el.remove();
	if (forgeWaiting) { forgeWaiting = false; forgeView.release?.(); }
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
		// A relic's ultimate: the eye cut-in with its name, then the leap.
		arenaView.onCutIn = ({ name, eyes, side, style }) => {
			// The cin hit itself stays inside the 3D view; mark the ultimate for the result summary.
			duelEvents.push({ kind: 'cutin', cin: true, time: fight?.time ?? 0 });
			// The crowd keeps quiet over the cut-in, then reacts to it.
			crowd.hold = true;
			// A cloaked relic gets the plain strip: its own close-up would give it away.
			const masked = !!duel?.cloaked && side === 1;
			const shown = playCutIn({ root: $('arena-stage'), eyes, name: nm.verb(name), colour: '#ffd36a', masked, style: masked ? undefined : style });
			// The move's own name in the crowd's mouth (never a cloaked relic's).
			crowd.verb = duel?.cloaked && side === 1 ? null : nm.verb(name);
			Promise.resolve(shown).then(() => { crowd.hold = false; crowdSay('ultimate', 1, true); });
			return shown;
		};
		carouselView = new mod.CarouselView({ onSwipe: (d) => turnCarousel(d) });
		preloadRigs = mod.preloadRigs;
		mod.setShake(!store.data.noShake);
		mod3d = mod;
		return true;
	})
	.catch((err) => {
		console.warn('OneCraft: 3D unavailable', err);
		threeFailed = true;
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

// The result screen's fanfare and roar are loops that we cut off ourselves
// (sfx.play has no handle to stop), so leaving the screen can silence them.
let resultAudioTimer = 0, fanfareTimer = 0;
function stopResultAudio() {
	clearTimeout(resultAudioTimer);
	clearTimeout(fanfareTimer);
	roarUntil = 0;
	sfx.stop('music-victory', { fade: 0.25 });
	sfx.stop('crowd-roar', { fade: 0.25 });
}
// A crowd roar that can be cut short: one at a time, `secs` long.
let roarUntil = 0, roarVol = 0;
function crowdRoar(volume, secs = 4) {
	const now = performance.now();
	if (now < roarUntil && volume <= roarVol) return; // a louder roar is still going
	roarUntil = now + secs * 1000;
	roarVol = volume;
	sfx.stop('crowd-roar', { fade: 0.1 });
	sfx.loop('crowd-roar', { volume, fade: 0.15 });
	clearTimeout(resultAudioTimer);
	resultAudioTimer = setTimeout(() => sfx.stop('crowd-roar', { fade: 1.2 }), secs * 1000);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) stopResultAudio(); });
window.addEventListener('pagehide', stopResultAudio);

// ---- the back button: each screen has a depth, and the page keeps that many
// history entries above its base, so Back steps back inside the game ----
const screenDepth = () => ({ home: 0, armory: pickingDuel ? 2 : 1, duels: 1, smith: 1, draw: 1, read: 2, forge: 3, empower: 4 + Math.max(0, STEPS.indexOf(draft?.step)), showcase: showcaseMode === 'new' ? 6 : 2, fighter: 3, arena: 4, result: 2 })[current] ?? 0;
let histN = 0, histGo = false; // entries above the base; a history.go() still on its way
function syncHistory() {
	if (histGo) return;
	const want = screenDepth();
	try {
		while (histN < want) { history.pushState({ ocN: histN + 1 }, ''); histN++; }
	} catch { return; } // refused: Back just leaves the page
	if (want < histN) { histGo = true; history.go(want - histN); }
}
// The screen's own "back".
function goBack() {
	const dlg = document.querySelector('dialog[open]');
	if (dlg) {
		if (dlg === quenchModal) closeQuenchModal();
		else dlg.close();
		return;
	}
	if (current === 'arena') { skipFight(); return; }
	if (empowering) { skipForge?.(); return; }
	if (current === 'armory') { if (pickingDuel) actions['pick-cancel'](); else show('home'); }
	else if (current === 'duels' || current === 'smith' || current === 'draw') show('home');
	else if (current === 'read') show('draw'); // not Redraw: the weapon stays kept
	else if (current === 'forge') actions['back-read']();
	else if (current === 'empower') actions['step-back']();
	else if (current === 'showcase') {
		if (showcaseMode !== 'new') actions['showcase-back']();
		else if (draft.oddity) actions['back-read']();
		else goEmpower('blessing');
	} else if (current === 'fighter') actions['fighter-back']();
	else if (current === 'result') { duelsView = 'practice'; show('duels'); }
}
window.addEventListener('popstate', (e) => {
	histN = e.state?.ocN ?? 0;
	if (histGo) { histGo = false; syncHistory(); return; }
	if (histN < screenDepth()) goBack();
	syncHistory();
});

// ---- an unfinished weapon is kept, in its own key so a stale tab can never
// overwrite the armory with it ----
const WIP_KEY = 'oneCraft.wip';
function keepDraft() {
	if (!draft || !(current === 'read' || current === 'forge' || current === 'empower' || (current === 'showcase' && showcaseMode === 'new'))) return;
	const { stats, analysis, pxPerM, aiDone, ranked, ...kept } = draft; // worked out again on the way back
	try { localStorage.setItem(WIP_KEY, JSON.stringify({ at: current, draft: kept })); } catch { /* full or private: nothing kept */ }
}
function keptDraft() {
	try {
		const kept = JSON.parse(localStorage.getItem(WIP_KEY) || 'null');
		return kept?.draft ? kept : null;
	} catch { return null; }
}
function dropDraft() {
	try { localStorage.removeItem(WIP_KEY); } catch { /* blocked storage */ }
}
function resumeDraft(kept) {
	try {
		draft = kept.draft;
		if (!Array.isArray(draft.outline) || !draft.grip || !draft.type) throw new Error('unexpected draft');
		benchLiquid = null;
		refreshDraft();
		if (kept.at === 'read') {
			renderRead();
			show('read');
			if (!draft.oddity && !draft.typed) askModel(draft);
		} else if (kept.at === 'forge') goForge();
		else if (kept.at === 'empower') goEmpower(draft.step);
		else if (kept.at === 'showcase') goShowcase();
		else throw new Error('unexpected draft');
	} catch (err) {
		console.warn('OneCraft: the unfinished weapon could not be read', err);
		dropDraft();
		draft = null;
		show('draw');
	}
}
window.addEventListener('pagehide', keepDraft);
document.addEventListener('visibilitychange', () => { if (document.hidden) keepDraft(); });

function show(name, { still = false } = {}) {
	const from = current, depth = screenDepth();
	dropPaper();
	if (current === 'arena' && name !== 'arena') stopFight();
	if (current === 'duels' && name !== 'duels') duelMsg = '';
	if ((current === 'result' && name !== 'result') || (current === 'arena' && name !== 'arena' && name !== 'result')) stopResultAudio();
	// The crowd only murmurs while you're in the arena.
	if (name !== 'arena') sfx.stop('crowd-ambience');
	// Music: a calm tune in the forge hall, the battle theme in the arena,
	// none elsewhere (the result screen plays its own short fanfare, and a relic's
	// weapon view its own tune: see renderShowcase).
	// A loss crossfades the battle theme into the defeat tune on the result screen (wins keep the fanfare).
	const lost = name === 'result' && document.querySelector('[data-screen="result"]')?.classList.contains('is-loss');
	sfx.music(lost ? 'music-defeat' : name === 'home' ? 'music-hall' : name === 'arena' ? 'music-battle' : name === 'fighter' ? 'music-inn' : null, { volume: name === 'home' ? 0.16 : name === 'fighter' ? 0.14 : 0.2 });
	if (name !== 'armory') { pickingDuel = false; pickSlot = null; }
	if (name !== 'home') hintVisit = null; // coming back to the hall is a new visit
	if (name === 'duels' && current !== 'duels') { rk.stale = true; duelOpps = null; }
	current = name;
	keepDraft();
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
	syncHistory();
	// A new screen slides in from the side it's on: by depth, and tabs at the
	// same depth by their order. The arena and result only fade (the stamp has its own
	// move), and a new weapon's page has its CSS reveal.
	if (name === from || still || (name === 'showcase' && showcaseMode === 'new')) return;
	const deeper = screenDepth() - depth;
	const back = deeper ? deeper < 0 : TAB_SCREENS.indexOf(name) < TAB_SCREENS.indexOf(from);
	const el = document.querySelector(`[data-screen="${name}"]`);
	if (name === 'showcase') for (const anim of el.getAnimations()) anim.finish(); // its longer CSS flash would show through after
	enter(el, name === 'arena' || name === 'result' ? 0 : back ? -22 : 22);
}

// --------------------------------------------------------------- home ---

function latestWeapon() {
	const w = store.data.weapons;
	return w.length ? w[w.length - 1] : null;
}

const metaLine = (w) => `${nm.type(w.type)}${w.trait ? ' · ' + nm.trait(w.trait) : ''}${WIELDERS[w.wielder] ? ' · ' + nm.role(w.wielder) : ''}`;

function renderHome() {
	sfx.music('music-hall', { volume: 0.16 }); // also on first load, not only on return
	const weapons = [...store.data.weapons].reverse();
	// An unfinished weapon is picked up from the same button.
	const go = document.querySelector('[data-action="home-draw"]');
	go.dataset.i18n = keptDraft() ? 'home.continue' : 'home.draw';
	applyStatic(go.parentElement);
	// The hall is made once the 3D module is in.
	threeReady.then((ok) => {
		if (current !== 'home') return;
		if (!ok) { $('hall-fallback').hidden = false; return; }
		const hall = ensureHallView();
		sleepTalk(false);
		hall.endRead(); // back to work after reading a drawing
		readShownFor = null;
		mount3d($('hall-stage'), hall, () => current === 'home' && hallView.setWeapons(weapons.map(hydrate)), $('hall-fallback'));
	});
}

// The smith talks in his sleep about a relic nobody has drawn yet: one relic a
// visit, a line at a time, plainer as more weapons are forged (onecraft-hints.js).
let hintVisit = null; // this visit's lines, chosen at his first mumble
let sleepSaid = null;
function hintLines() {
	if (!hintVisit) {
		hintVisit = visitHint(store.data.hintState, {
			relics: ODDITIES, owned: ownedRelic, created: store.data.weapons.map((w) => w.created),
			now: Date.now(), old: store.data.hint,
		});
		store.data.hintState = hintVisit.state;
		store.save();
		sleepSaid = null;
	}
	return hintVisit.lines;
}
function sleepTalk(on) {
	const el = $('sleep-bubble');
	const lines = on && current === 'home' ? hintLines() : [];
	if (!lines.length) { el.hidden = true; return; }
	// The plainest line first, then any he knows but not the same one twice.
	const others = lines.filter((l) => l !== sleepSaid);
	sleepSaid = sleepSaid === null || !others.length ? lines[lines.length - 1] : pick(others);
	el.textContent = tx(sleepSaid);
	el.hidden = false; el.classList.remove('is-on'); void el.offsetWidth; el.classList.add('is-on');
}

let hallView = null;
function ensureHallView() {
	if (!hallView && mod3d) {
		hallView = new mod3d.HallView();
		// The smith's hammer rings on the anvil, softly, while you're home.
		hallView.onStrike = () => { if (current === 'home') sfx.play('anvil', { volume: 0.28, rate: 1.15, detune: 0.05 }); };
		hallView.onMumble = sleepTalk;
		// A hiss as the work goes in the tub; a clatter as he jolts awake.
		hallView.onSound = (kind, info) => {
			if (kind === 'anvil') { // the forge-to-empower cinematic
				// Its final blow lands heavier.
				if (empowering && info?.last) { sfx.play('anvil', { volume: 0.75, rate: 0.85 }); sfx.play('thud', { volume: 0.3 }); }
				else if (current === 'home' || current === 'forge') sfx.play('anvil', { volume: 0.5 });
				return;
			}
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
	// A drawing already on the sheet moves with it when the size changes.
	const before = draw.w && draw.h && draw.stroke.length && (Math.abs(r.width - draw.w) > 0.5 || Math.abs(r.height - draw.h) > 0.5) ? presetMap() : null;
	draw.w = r.width;
	draw.h = r.height;
	if (before) {
		const after = presetMap();
		// New objects each time: the stroke and the outline can share points.
		const move = (p) => ({ ...p, x: after.x((p.x - before.x(0)) / before.s), y: after.y((p.y - before.y(0)) / before.s) });
		draw.stroke = draw.stroke.map(move);
		if (draw.outline) draw.outline = draw.outline.map(move);
	}
	if (!draw.ringPlaced) {
		const m = presetMap();
		draw.ring.x = m.x(PRESET_GRIP.x);
		draw.ring.y = m.y(PRESET_GRIP.y);
	}
	draw.ring.x = Math.min(draw.w - 20, Math.max(20, draw.ring.x));
	draw.ring.y = Math.min(draw.h - 20, Math.max(20, draw.ring.y));
	if (draw.mirror) draw.ring.x = draw.w / 2; // the ring sits on the fold
	placeRing();
	renderSheet();
	if (before && draw.outline) evaluate(); // read again at the new size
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
	resetStroke(); // a clean sheet every time
	draw.mirror = $('mirror').checked;
	$('fold').hidden = !draw.mirror;
	requestAnimationFrame(resizeSheet);
	sfx.preload(['swing']);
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
	// The captured pointer can leave the page; the online server refuses off-page points.
	const x = Math.min(r.width, Math.max(0, e.clientX - r.left)), y = Math.min(r.height, Math.max(0, e.clientY - r.top));
	return { x, y, t: e.timeStamp };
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
		$('guess').textContent = r.error === 'grip' ? tx('draw.throughHand') : tx('draw.hmm');
		return;
	}
	draw.liveAxis = r.analysis.axis;
	const s = draw.stroke;
	const sure = draw.mirror || dist(s[0], s[s.length - 1]) < maxGap();
	// The type is only told on the next screen; here, just whether it closes.
	$('guess').textContent = sure ? '' : tx('draw.hmm');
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

const redrawAction = () => [tx('draw.redraw'), () => resetStroke(), true];

function finishStroke() {
	const s = draw.stroke;
	if (s.length < 8) {
		resetStroke();
		hint(tx('draw.h.short'), [redrawAction()]);
		return;
	}
	const outline = draw.mirror ? mirrorOutline(s, draw.w / 2) : closeStroke(s, maxGap());
	if (!outline) {
		draw.outline = null;
		hint(tx('draw.h.open'), [redrawAction()]);
		$('guess').textContent = tx('draw.almost');
		return;
	}
	draw.outline = outline;
	evaluate();
}

function evaluate() {
	if (!draw.outline) return;
	let r = readWeapon(draw.outline, draw.ring, { mirror: draw.mirror });
	// A relic's handle may go round the hand, not through the ring.
	if (r.error === 'grip' && (matchOddity(draw.outline) || nearOddity(draw.outline))) r = readWeapon(draw.outline, { ...draw.ring, r: draw.ring.r * 2.5 }, { mirror: draw.mirror });
	draw.result = r;
	document.querySelector('[data-action="read"]').disabled = !!r.error;
	ringEl.classList.toggle('is-missed', r.error === 'grip');
	if (r.error === 'grip') {
		hint(tx('draw.h.grip'), [redrawAction()]);
	} else if (r.error === 'tangled') {
		hint(tx('draw.h.tangled'), [redrawAction()]);
	} else if (r.error) {
		hint(tx('draw.h.small'), [redrawAction()]);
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
	draw.ghost = { pts: [], t0: performance.now(), progress: reducedMotion() ? 1 : 0 };
	const tick = (now) => {
		if (!draw.ghost) return;
		if (!reducedMotion()) draw.ghost.progress = (Math.max(0, now - draw.ghost.t0) / 3200) % 1.35; // the first frame can start before t0
		renderSheet();
		if (!reducedMotion()) ghostRaf = requestAnimationFrame(tick);
	};
	cancelAnimationFrame(ghostRaf);
	ghostRaf = requestAnimationFrame(tick);
}

function renderGhost() {
	const g = draw.ghost;
	// Placed as it's drawn: on a first visit the sheet has no size yet when the intro starts.
	const m = presetMap();
	g.pts = swordOutline().map((p) => ({ x: m.x(p.x), y: m.y(p.y) }));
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
	// The page as drawn, before anything changes: it flies on to the smith.
	const fly = !reducedMotion() && {
		from: sheetEl.getBoundingClientRect(),
		a: draw.outline.map((p) => ({ x: p.x / draw.w, y: p.y / draw.h })),
		b: onSmithPaper(draw.outline),
	};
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
	// A relic still being hinted at keeps its name out of the console.
	try { console.info('OneCraft oddity check', oddKey, Object.fromEntries(Object.entries(oddityScores(draw.outline)).filter(([k]) => !ODDITIES[k].hints || ownedRelic(k)))); } catch { /* never block the read */ }
	if (oddKey) makeOddity(oddKey);
	else {
		const near = nearOddity(draw.outline, ownedRelic); // skips the ones he has made
		draft.near = !!near && !ownedRelic(near);
		if (draft.near) { store.data.hintState = noteNear(store.data.hintState, near); store.save(); } // he'll mumble about it
	}
	refreshDraft();
	paperFlight = fly || null;
	renderRead();
	show('read', { still: !!fly });
	if (fly) flyToSmith(fly);
	if (!draft.oddity) askModel(draft);
}

// The drawing leaves its page and lands in the smith's hands on the read screen.
function flyToSmith(fly) {
	const mine = paperFlight;
	const screen = document.querySelector('[data-screen="read"]');
	screen.querySelectorAll('.eyebrow, .read-title, .read-note, .read-final, .screen-actions').forEach((el, i) => enter(el, 0, { dy: 10, delay: 100 + i * 60 }));
	const cv = $('read-canvas');
	cv.style.visibility = 'hidden'; // one paper only: the flying one
	const box = cv.closest('.read-sheet').getBoundingClientRect();
	const h = box.height * 0.45, w = h * 0.775;
	const fallback = { left: box.left + (box.width - w) / 2, top: box.top + (box.height - h) / 2, width: w, height: h };
	const to = () => {
		if (hallView && stage?.view === hallView) {
			const r = hallView.sheetRect?.(stage.canvas.getBoundingClientRect());
			return r?.width > 1 ? r : null;
		}
		if (!threeFailed) return null;
		// No 3D: land so the outline lies on the flat drawing.
		const c = cv.getBoundingClientRect();
		const s = Math.min(c.width / cv.width, c.height / cv.height) / Math.min(260 / 600, 350 / 760);
		return { left: c.left + (c.width - 310 * s) / 2, top: c.top + (c.height - 400 * s) / 2, width: 310 * s, height: 400 * s };
	};
	sfx.play('swing', { volume: 0.18, rate: 0.8 });
	flyPaper({ ...fly, to, fallback, ms: 720 }).then((el) => {
		if (paperFlight !== mine) { el.remove(); return; }
		paperFlight = null;
		cv.style.visibility = '';
		if (hallView) hallView.paperAway = false;
		if (current !== 'read') { el.remove(); return; }
		el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: 'forwards' });
		setTimeout(() => el.remove(), 130);
	});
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
	// Big enough that a thin bow string stays a visible line.
	cv.width = 512;
	cv.height = 512;
	const c = cv.getContext('2d');
	c.fillStyle = '#ffffff';
	c.fillRect(0, 0, 512, 512);
	drawOutline(c, d.outline, { x: 24, y: 24, w: 464, h: 464 }, { line: 4 });
	// The smith's shout waits on this (see renderRead).
	let aiFinished;
	d.aiDone = new Promise((r) => { aiFinished = r; });
	// Local play (a plain static server has no /api) uses the live classifier.
	const host = location.hostname;
	const local = host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost');
	try {
		const res = await fetch(local ? 'https://terrancehah.com/api/onecraft-classify' : '/api/onecraft-classify', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ image: cv.toDataURL('image/png') }),
		});
		const { type } = await res.json();
		if (draft !== d || !TYPES[type]) return;
		d.typed = true; // answered: a resumed draft doesn't ask again
		if (type === d.type) return;
		d.type = type;
		d.bonus = type === 'oddity' ? rollOddityBonus() : null;
		refreshDraft();
		// Still before the shout: the reveal reads the new type itself. Only a
		// late answer, after the reveal, redraws the screen.
		if (current === 'read' && !$('read-go').disabled) renderRead();
	} catch { /* no answer: keep the shape rules' reading */ }
	finally { aiFinished(); }
}

function refreshDraft() {
	const w = weaponFromOutline(draft.outline, draft.grip, draft);
	draft.stats = w.stats;
	draft.analysis = w.analysis;
	draft.pxPerM = w.pxPerM;
}

function renderRead() {
	const named = ODDITIES[draft.oddity];
	const odd = draft.type === 'oddity' || !!named;
	// An oddity skips the forge and empower: it's ready to take.
	// Found again: the discovery still plays, but it leads to the armory.
	const owned = named && ownedRelic(draft.oddity);
	// Nothing gives the verdict away before the smith says it: the title,
	// the note and the button wait for his shout. The words are made on
	// demand so a language switch can redo them.
	const words = () => ({
		lead: named ? tx('read.leadNamed') : tx('read.leadType'),
		type: named ? tx('read.named', { name: nm.oddity(draft.oddity, named.name) }) : nm.typeA(draft.type),
		verdict: named ? tx('read.verdictNamed', { name: nm.oddity(draft.oddity, named.name) }) : (draft.type === 'oddity') ? tx('read.verdictOdd') : tx('read.verdict', { type: nm.typeA(draft.type, true) }),
		go: owned ? tx('read.goOwned') : named ? tx('read.goNamed') : tx('read.goForge'),
		note: owned
			? tx('read.noteOwned')
			: named
			? tx('read.noteNamed')
			: draft.near // almost a relic he remembers
			? tx('read.noteNear')
			: draft.type === 'oddity'
			? tx('read.noteOdd', { bonus: ODDITY_BONUSES[draft.bonus] ? nm.bonus(draft.bonus).toLowerCase() : tx('read.surprise') })
			: nm.typeStyle(draft.type).toLowerCase(), // numbers stay hidden until it's finished
	});
	$('read-lead').textContent = tx('read.lead');
	$('read-type').textContent = '';
	$('read-go').textContent = tx('read.thinking');
	$('read-go').disabled = true;
	const cv = $('read-canvas');
	const c = cv.getContext('2d');
	c.clearRect(0, 0, cv.width, cv.height);
	drawOutline(c, draft.outline, { x: 20, y: 20, w: cv.width - 40, h: cv.height - 40 }, { line: 8, grip: draft.grip });
	const sheet = $('read-stage').closest('.read-sheet');
	// A relic's discovery: the seal waits for the reveal, then slams down.
	sheet.classList.remove('is-relic-found');
	$('read-seal').hidden = !odd || !!named;
	// The smith's verdict, on the 3D read screen.
	const verdict = words().verdict;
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
			let shouting = false;
			const shout = () => {
				if (current !== 'read' || !bubble.hidden || shouting) return;
				shouting = true;
				// Wait for the AI's answer (up to ~6 s), so the shout is its verdict.
				Promise.race([draft.aiDone || Promise.resolve(), new Promise((r) => setTimeout(r, 6000))]).then(() => {
					if (current !== 'read' || readShownFor !== draft) return;
					bubble.textContent = words().verdict;
					$('read-seal').hidden = !(draft.type === 'oddity' || !!named) || !!named;
					bubble.hidden = false; bubble.classList.remove('is-on'); void bubble.offsetWidth; bubble.classList.add('is-on');
					readReveal();
				});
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
			hall.paperAway = !!paperFlight; // his copy stays unseen until the flying one lands
			hall.read(cv, { relic: !!named });
			// If the smith isn't there to tell us, shout anyway.
			clearTimeout(readBubbleTimer);
			readBubbleTimer = setTimeout(shout, 6000);
		});
	});
	$('read-note').textContent = '';
	readReveal = () => {
		const w = words();
		$('read-lead').textContent = w.lead;
		$('read-type').textContent = w.type;
		$('read-note').textContent = w.note;
		$('read-go').textContent = w.go;
		$('read-go').disabled = false;
	};
	// A language switch mid-read: the bubble and, once told, the title and button.
	readRelang = () => {
		bubble.textContent = words().verdict;
		if (!$('read-go').disabled) { readReveal(); return; }
		$('read-lead').textContent = tx('read.lead');
		$('read-go').textContent = tx('read.thinking');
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
	(m) => `${aspects.map((k) => `${nm.aspect(k).toLowerCase()} ${dotsFor(m.rating[k])}`).join(tx('sep.clause'))}${tx('sep.clause')}${tx('forge.weightX', { d: m.density.toFixed(2) })}`,
]));

// A pure build found: a big card over the screen for a moment, which then
// shrinks into the line it leaves in the material note.
let discoveryTimer = 0;
function showDiscovery(key) {
	const pop = $('discovery');
	const m = MATERIALS[key];
	pop.style.setProperty('--mat', m.base);
	pop.innerHTML = `<span class="discovery-icon">${materialIcon(key)}</span><span class="pure-found">${tx('pure.found')}</span><span class="discovery-text">${pureLine(key)}</span>`;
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
	const { peak, lost } = pureTextL(key);
	return tx('pure.line', { mat: nm.material(key).toLowerCase(), peak, lost: lost.length ? tx('pure.lost', { list: lost.join(tx('sep.item')) }) : '' });
}

// A bow's head is its string and its haft its body (see partName).
const PART_JOB = new Proxy({}, { get: (_, part) => tx(`job.${partName(draft?.type, part)}`) });
const PART_LABEL = new Proxy({}, { get: (_, part) => tx(`part.${partName(draft?.type, part)}`) });

function selectPart(part) {
	activePart = part;
	for (const b of document.querySelectorAll('[data-part]')) b.setAttribute('aria-pressed', String(b.dataset.part === part));
	$('part-now').innerHTML = tx('forge.partNow', { part: PART_LABEL[part], job: PART_JOB[part] });
	if (draft?.colours) forgeView?.highlight(part, MATERIALS[draft.colours[part]].base);
	renderSwatches();
	renderRuler();
	if (draft?.stats) renderStats();
}

// A note by your finger: which part you picked and what it's for.
let tipTimer = 0;
function showPartTip(part, at, text = null) {
	const tip = $('part-tip');
	tip.innerHTML = text ?? tx('forge.partTip', { part: PART_LABEL[part], job: PART_JOB[part] });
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
const blessingIcon = (key) => BLESSING_ICON[key] ? inkIcon(BLESSING_ICON[key], 'bless-icon') : (BLESSINGS[key]?.icon || '');
const powerIcon = (key) => inkIcon(POWER_ICON[key], 'power-icon');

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
	['power', 'Power', 'head', [7, 22], (v) => tx('fmt.hit', { v: v.toFixed(0) })],
	['crit', 'Crit', 'head', [0.04, 0.3], (v) => pct(Math.min(1, v))],
	['durability', 'Durability', 'haft', [4, 36], (v) => (v === Infinity ? tx('fmt.unbreakable') : tx('fmt.blows', { v }))],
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
	for (const [k] of SPEC) {
		if (k === 'reach' || k === 'weight' || !fx[k]) continue;
		(fx[k] > 0 ? pros : cons).push(nm.aspect(k));
	}
	if (fx.weight) (fx.weight > 0 ? cons : pros).push(fx.weight > 0 ? tx('forge.heavier') : tx('forge.lighter'));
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
		b.setAttribute('aria-label', tx('forge.useFor', { mat: nm.material(key), part: nm.part(activePart, draft.type) }));
		// Two little bars: how good this material is at this part's two jobs.
		b.innerHTML = `${materialIcon(key)}<span>${nm.material(key)}</span>`;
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
		<p class="choice-head"><b>${nm.material(key)} ${nm.part(activePart, draft.type)}</b> <span>${esc(nm.note(key))}</span></p>
		${pros.length || cons.length ? prosCons({ pros, cons }) : `<p class="choice-sub">${tx('forge.middle')}</p>`}
		${pure ? `<p class="pure-line"><span class="pure-found">${tx('pure.found')}</span> ${pureLine(pure)}</p>` : ''}`;
}

// One spec sheet. Rows are built once so bars glide when a choice changes
// them; the rows the current part decides are lit.
let lastNumbers = null;
function renderStats(changed = false) {
	const n = numbersFor(draft.colours);
	const box = $('forge-stats');
	if (!box.children.length) {
		box.innerHTML = SPEC.map(([k, , by]) => `
			<div class="spec-row" data-spec="${k}" data-by="${by}">
				<span class="spec-by">${nm.part(by, draft.type)}</span><span class="spec-label">${nm.aspect(k)}</span>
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
		row.querySelector('.spec-by').textContent = nm.part(by, draft.type);
		const v = n[k];
		// Material stats fill by level out of 6: a strong mixed build tops out
		// at 75% (level 4.5), only an extreme build fills the bar. Weight and
		// reach keep their physical scale.
		const lvl = n.levels?.[k];
		const w = lvl != null ? Math.max(4, Math.min(100, (100 * lvl) / 6)) : v === Infinity ? 100 : Math.max(4, Math.min(100, (100 * (v - lo)) / (hi - lo)));
		row.querySelector('i').style.width = `${w}%`;
		row.querySelector('.stat-num').textContent = fmt(v);
		row.setAttribute('aria-label', tx('forge.rowAria', { label: row.querySelector('.spec-label').textContent, n: Math.round(w / 20) }));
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

function goForge(fromRead = false) {
	// From the read screen, the paper in the smith's hands flies on into the forge.
	const paper = fromRead && !reducedMotion() && stage && stage.view === hallView
		? hallView?.sheetRect?.(stage.canvas.getBoundingClientRect()) : null;
	show('forge', { still: !!paper });
	sfx.preload(['anvil', 'status-burn']);
	// The rest of the page eases in; not the stage, which is being measured.
	if (paper) [...document.querySelector('[data-screen="forge"]').children].filter((el) => el !== $('forge-stage')).forEach((el, i) => enter(el, 0, { dy: 10, delay: 100 + i * 40 }));
	$('forge-type').textContent = nm.type(draft.type).toLowerCase();
	// Parts are lassos now. A weapon with none gets the game's guesses to
	// correct (a bow's string found if it can be); older seams are converted.
	// Guesses made for another type (the model changed its mind) are redone.
	if (draft.bandsAutoFor && draft.bandsAutoFor !== draft.type) draft.bands = null;
	if (!draft.bands?.lassos) {
		const auto = !draft.bands;
		draft.bands = upgradeBands(draft.analysis, draft.bands, draft.pxPerM, draft.type);
		draft.bandsAutoFor = auto ? draft.type : null;
		refreshDraft();
	}
	setPartNames();
	selectPart('head');
	renderStats();
	setPen(false);
	// The part note names what's selected from the start.
	// A bow whose string couldn't be found asks for it.
	const noString = draft.type === 'bow' && !draft.bands.lassos.head.length;
	setTimeout(() => current === 'forge' && showPartTip(noString ? null : activePart, { x: 0, y: $('forge-stage').clientHeight * 0.3 }, noString ? tx('lasso.noString') : null), paper ? 1900 : 500);
	mount3d($('forge-stage'), forgeView, () => {
		if (current !== 'forge') return;
		// The metal filling out, when the paper brought it.
		forgeView.onFill = paper ? () => { if (current === 'forge') sfx.play('anvil', { volume: 0.3, rate: 1.2 }); } : null;
		// Only from the read screen is there a page to lift off.
		forgeView.setWeapon(draft, { fold: fromRead, wait: !!paper });
		if (paper) landPaper(paper);
		forgeView.highlight(activePart, MATERIALS[draft.colours[activePart]].base);
	}, $('forge-fallback'));
	requestAnimationFrame(renderRuler);
}

// The paper flies into the forge stage, its ink landing where the flat weapon
// lies; then the weapon lifts off it.
function landPaper(from) {
	forgeWaiting = true;
	const run = ++forgeFlight;
	const stageEl = $('forge-stage');
	const release = () => {
		if (run !== forgeFlight || !forgeWaiting) return;
		forgeWaiting = false;
		forgeView.release?.();
	};
	try {
		forgeView.weapon.updateWorldMatrix(true, false);
		const r = stageEl.getBoundingClientRect();
		const area = { left: r.left + stageEl.clientLeft, top: r.top + stageEl.clientTop, width: stageEl.clientWidth, height: stageEl.clientHeight }; // what the canvas fills
		const b = draft.outline.map((p) => {
			const q = forgeView.screenOf(...sheetToLocal(draft.analysis, [p.x, p.y]), area);
			return { x: (q.x - area.left) / area.width, y: (q.y - area.top) / area.height };
		});
		flyPaper({ from, to: () => stageEl.getBoundingClientRect(), a: onSmithPaper(draft.outline), b, ms: 620 }).then((el) => {
			if (run !== forgeFlight || current !== 'forge' || !el.isConnected) { el.remove(); release(); return; }
			el.className = 'forge-paper';
			el.removeAttribute('style');
			stageEl.appendChild(el);
			release();
			const gone = () => el.remove();
			el.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 18px' }], { delay: 350, duration: 650, easing: 'ease-in', fill: 'forwards' }).finished.then(gone, gone);
			setTimeout(gone, 1400);
		});
	} catch (err) {
		console.warn(err);
		release();
	}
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
	if (bands.headPath || bands.gripPath || bands.lassos) {
		// Drawn seams and lassos: paint the parts straight from the part grid.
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
	for (const part of (bands.headPath || bands.gripPath || bands.lassos) ? [] : ['grip', 'haft', 'head']) {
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
	for (const which of bands.lassos ? [] : ['grip', 'head']) {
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
		el.classList.toggle('is-armed', pen.on && pen.part === PEN_PART[el.dataset.seam]);
	}
}

// ---- the lasso pen: circle a part with a finger ----
// Tap a pen on the ruler (or the Head / Grip chip), then draw a loop round
// what belongs to that part. An open loop closes itself. The weapon inside
// lights up (red head, blue grip, hatched); more loops add to a part.
// Tap a lit region to take its last loop off; Undo / Clear do the same.

const PEN_PART = { headStart: 'head', gripEnd: 'grip' };
const LIT = { head: C.red, grip: C.blue };
const pen = { on: false, part: null, pts: [], el: $('seam-pen'), raf: 0 };

// Words and chips that name a bow's parts differently (String / Body).
function setPartNames() {
	const type = draft?.type;
	const bow = type === 'bow';
	for (const b of document.querySelectorAll('.part-picker [data-part]')) {
		const k = partName(type, b.dataset.part);
		b.querySelector('span').dataset.i18n = `part.${k}`;
		b.querySelector('small').dataset.i18n = `job.${k}`;
	}
	for (const el of rulerEl.querySelectorAll('[data-seam]')) {
		const head = el.dataset.seam === 'headStart';
		const word = head && bow ? 'string' : head ? 'head' : 'grip';
		el.querySelector('span').dataset.i18n = `seam.${word}Txt`;
		el.dataset.i18nAria = `seam.${word}Aria`;
		el.setAttribute('data-i18n-aria', `seam.${word}Aria`);
	}
	const guide = document.querySelectorAll('[data-bind="forge-guide"] li[data-i18n-html]');
	guide[0]?.setAttribute('data-i18n-html', bow ? 'guide.string' : 'guide.head');
	guide[1]?.setAttribute('data-i18n-html', bow ? 'guide.body' : 'guide.haft');
	applyStatic(document.querySelector('[data-screen="forge"]'));
	applyStatic($('forge-guide'));
}

function setPen(part) {
	const on = !!part;
	pen.on = on;
	pen.part = part || null;
	pen.pts = [];
	pen.el.hidden = !on;
	$('forge-stage').classList.toggle('is-penning', on);
	if (forgeView) forgeView.faceOn = on;
	// The hints are icons: turn and tap, or the pen while circling a part.
	const hints = $('forge-note');
	for (const el of hints.querySelectorAll('[data-hint]')) el.hidden = on ? el.dataset.hint !== 'pen' : el.dataset.hint === 'pen';
	hints.setAttribute('aria-label', on ? tx('lasso.pen', { part: PART_LABEL[part].toLowerCase() }) : tx('forge.turnTap'));
	for (const el of rulerEl.querySelectorAll('[data-seam]')) el.classList.toggle('is-armed', on && PEN_PART[el.dataset.seam] === part);
	cancelAnimationFrame(pen.raf);
	const g = pen.el.getContext('2d');
	if (on) {
		const r = $('forge-stage').getBoundingClientRect();
		pen.el.width = r.width * devicePixelRatio;
		pen.el.height = r.height * devicePixelRatio;
		pen.raf = requestAnimationFrame(lassoPaint);
	} else g.clearRect(0, 0, pen.el.width, pen.el.height);
}

// Everything the overlay shows, every frame: the lit loops, then the loop
// being drawn as marching dashes. Screen points come from the 3D view, so
// it follows the weapon as it turns face-on.
function lassoPaint(now = 0) {
	if (!pen.on) return;
	pen.raf = requestAnimationFrame(lassoPaint);
	const g = pen.el.getContext('2d');
	g.setTransform(1, 0, 0, 1, 0, 0);
	g.clearRect(0, 0, pen.el.width, pen.el.height);
	const a = draft?.analysis;
	if (!a || !forgeView?.weapon || !stage?.canvas) return;
	const rect = stage.canvas.getBoundingClientRect();
	const own = pen.el.getBoundingClientRect();
	g.scale(devicePixelRatio, devicePixelRatio);
	const toScreen = (u, v) => {
		const p = forgeView.screenOf(u, v, rect);
		return { x: p.x - own.left, y: p.y - own.top };
	};
	g.save();
	g.beginPath();
	a.local.forEach((q, i) => { const p = toScreen(q.u, q.v); if (i) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y); });
	g.closePath();
	g.clip();
	const lassos = currentBands().lassos || { head: [], grip: [] };
	for (const part of ['grip', 'head']) {
		g.fillStyle = part === pen.part ? `${LIT[part]}AA` : `${LIT[part]}55`;
		g.strokeStyle = `${C.ink}99`;
		g.lineWidth = 1.5;
		for (const loop of lassos[part]) {
			g.save();
			g.beginPath();
			loop.forEach((q, i) => { const [u, v] = sheetToLocal(a, q); const p = toScreen(u, v); if (i) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y); });
			g.closePath();
			g.fill();
			g.clip();
			// Hatch: heavy-ink diagonal lines.
			const w = own.width, h = own.height;
			g.beginPath();
			for (let x = -h; x < w; x += 9) { g.moveTo(x, h); g.lineTo(x + h, 0); }
			g.stroke();
			g.restore();
		}
	}
	g.restore();
	if (pen.pts.length > 1) {
		g.strokeStyle = C.ink;
		g.lineWidth = 3.5;
		g.lineCap = g.lineJoin = 'round';
		g.setLineDash([9, 6]);
		g.lineDashOffset = -now / 40;
		g.beginPath();
		pen.pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
		g.stroke();
		// The loop will close itself: a lighter dash back to the start.
		g.globalAlpha = 0.45;
		g.beginPath();
		g.moveTo(pen.pts[pen.pts.length - 1].x, pen.pts[pen.pts.length - 1].y);
		g.lineTo(pen.pts[0].x, pen.pts[0].y);
		g.stroke();
		g.globalAlpha = 1;
		g.setLineDash([]);
	}
}

// New lassos in, everything that reads parts brought up to date.
function applyLassos(lassos, partTouched) {
	draft.bands = withLassos(draft.analysis, lassos, draft.pxPerM, draft.type);
	draft.bandsAutoFor = null;
	refreshDraft();
	renderRuler();
	renderStats();
	// Maces, axes and bows change shape with their parts (head swell, a
	// thin string): rebuild the model. Otherwise just repaint it.
	if (forgeView?.weapon && (draft.type === 'bow' || (partTouched === 'head' && ['blunt', 'axe'].includes(draft.type)))) {
		forgeView.setWeapon(draft, { keepView: true });
		forgeView.faceOn = pen.on;
		forgeView.highlight(activePart, MATERIALS[draft.colours[activePart]].base);
	} else forgeView?.setParts(draft);
}

// The loops as they stand, ready to change.
const loopsNow = () => cleanLassos(currentBands().lassos || { head: [], grip: [] });
// Every loop can go: the game's own guesses are only a pre-fill.
const keepFrom = () => 0;

function takeOff(part, index, at) {
	const l = loopsNow();
	if (index < keepFrom(part) || index >= l[part].length) return false;
	l[part].splice(index, 1);
	if (!l[part].length) l.auto[part] = false;
	applyLassos(l, part);
	showPartTip(null, at, tx('lasso.removed', { part: PART_LABEL[part].toLowerCase() }));
	return true;
}

const tipAt = (e) => { const r = $('forge-stage').getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

pen.el.addEventListener('pointerdown', (e) => {
	try { pen.el.setPointerCapture(e.pointerId); } catch { /* not a live pointer */ }
	const r = pen.el.getBoundingClientRect();
	pen.pts = [{ x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY }];
});
pen.el.addEventListener('pointermove', (e) => {
	if (!pen.pts.length) return;
	const r = pen.el.getBoundingClientRect();
	const last = pen.pts[pen.pts.length - 1];
	if (Math.hypot(e.clientX - last.cx, e.clientY - last.cy) < 3) return;
	pen.pts.push({ x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY });
});
pen.el.addEventListener('pointercancel', () => { pen.pts = []; });
pen.el.addEventListener('pointerup', (e) => {
	const pts = pen.pts;
	pen.pts = [];
	const part = pen.part;
	if (!forgeView || !stage?.canvas || !part || !pts.length) return setPen(false);
	const rect = stage.canvas.getBoundingClientRect();
	const a = draft.analysis;
	const at = tipAt(e);
	const travel = pts.reduce((t, p, i) => t + (i ? Math.hypot(p.cx - pts[i - 1].cx, p.cy - pts[i - 1].cy) : 0), 0);
	// A tap: on a lit region it takes that region's last loop off; on the
	// weapon it does nothing; off the weapon it puts the pen away.
	if (pts.length < 2 || travel < 14) {
		const hit = forgeView.planeAt(e.clientX, e.clientY, rect);
		const onWeapon = forgeView.localAt(e.clientX, e.clientY, rect);
		if (hit && onWeapon) {
			const [x, y] = localToSheet(a, hit.u, hit.v);
			const lassos = loopsNow();
			for (const p of [part, part === 'head' ? 'grip' : 'head']) {
				const inside = loopsAt(a, lassos, p, x, y).filter((i) => i >= keepFrom(p));
				if (inside.length) { takeOff(p, inside[inside.length - 1], at); return; }
			}
			return;
		}
		return setPen(false);
	}
	// A stroke: its points on the weapon's plane, then onto the sheet.
	const sheet = [];
	for (const p of pts) {
		const h = forgeView.planeAt(p.cx, p.cy, rect);
		if (h) sheet.push(localToSheet(a, h.u, h.v));
	}
	const loop = lassoLoop(sheet);
	if (!loop || !loopHitsWeapon(a, loop)) return showPartTip(null, at, tx('lasso.missed'));
	const l = loopsNow();
	// The player's first loop replaces the game's guess for that part.
	// if (l.auto[part]) { l[part] = []; l.auto[part] = false; }
	// l[part].push(loop);
	// A new loop replaces every earlier loop of that part (the game's guess or the player's own).
	l[part] = [loop];
	l.auto[part] = false;
	applyLassos(l, part);
	showPartTip(null, at, tx('lasso.added', { part: PART_LABEL[part].toLowerCase() }));
});

// Touching anywhere outside the stage (but not a ruler pen, which
// switches itself), or pressing Escape, puts the pen away.
document.addEventListener('pointerdown', (e) => {
	if (!pen.on || pen.el.contains(e.target) || e.target.closest?.('[data-seam]')) return;
	setPen(false);
}, true);
document.addEventListener('keydown', (e) => { if (pen.on && e.key === 'Escape') setPen(false); });

// The pens on the ruler: tap one, then circle that part on the weapon.
for (const el of rulerEl.querySelectorAll('[data-seam]')) {
	el.addEventListener('click', (e) => {
		e.stopPropagation();
		const part = PEN_PART[el.dataset.seam];
		setPen(pen.on && pen.part === part ? false : part);
	});
}

// Line seams (the old step) are gone from the UI; this stays for anything
// that still moves a seam by number.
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

let empowering = false; // the forge-to-empower cinematic is playing
let skipForge = null; // ends it, whichever part it's in

// Set up the quench scene while the film covers it, so nothing pops in later.
// This also hands it the forge's latest work: after a change of material the
// draft is the same object, so the scene would otherwise keep the old weapon.
function readyQuench() {
	if (blessView) blessView.record = null; // the blessing scene builds it afresh too
	try {
		const view = ensureQuenchView();
		if (!view) return;
		// (A re-quench still waiting for its choice goes on showing its new power.)
		if (!view.busy) view.setWeapon(draft.roll ? { ...draft, ...draft.roll } : draft, { cooled: !!draft.trait });
		mod3d.preloadSmithy().then(() => stage.renderer.compile(view.scene, view.camera)).catch((err) => console.warn(err));
	} catch (err) { console.warn(err); }
}

function goEmpower(step = draft.step || 'quench', opts) {
	// The fighters will be needed at the wielder step: start fetching now.
	threeReady.then((ok) => ok && preloadRigs?.().catch(() => {}));
	threeReady.then((ok) => ok && mod3d?.preloadSmithy().catch(() => {}));
	draft.step = step;
	// Offers are three visitors, each with a blessing (older drafts: keys).
	if (!draft.offers || typeof draft.offers[0] === 'string') draft.offers = offerBlessers();
	show('empower', opts);
	$('empower-name').textContent = nm.type(draft.type).toLowerCase();
	renderEmpower();
	// Back (or a reload) in the middle of choosing: ask again.
	if (draft.step === 'quench' && draft.roll && !quenchView?.busy) openQuenchModal();
}

function renderEmpower(fresh = false) {
	// The carousel's 3D only runs while its step is open.
	if (draft.step !== 'wielder' && stage?.view === carouselView) stage.unmount();
	if (draft.step !== 'quench' && stage?.view === quenchView && quenchView) stage.unmount();
	if (draft.step !== 'blessing' && stage?.view === blessView && blessView) stage.unmount();
	const i = STEPS.indexOf(draft.step);
	// Where you are, in one line (the step tabs are hidden to save room).
	$('empower-step').textContent = tx('empower.step', { i: i + 1, n: STEPS.length, name: tx(draft.step === 'quench' ? 'empower.quench' : 'empower.blessing') });
	for (const li of $('stepper').children) {
		const k = STEPS.indexOf(li.dataset.step);
		li.classList.toggle('is-current', k === i);
		li.classList.toggle('is-done', k !== i && stepDone(li.dataset.step));
		// You can jump back, or forward only past finished steps.
		li.querySelector('button').disabled = k > i && !STEPS.slice(0, k).every(stepDone);
	}
	for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== draft.step;
	$('step-next').textContent = draft.step === STEPS[STEPS.length - 1] ? tx('empower.finish') : tx('empower.next');
	({ quench: () => renderQuench(fresh), blessing: renderBlessings })[draft.step]?.();
	if (draft.step !== 'quench') renderEmpowerBar(); // renderQuench draws its own
}

function prosCons({ pros, cons }) {
	return `<ul class="pros">${pros.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>${cons.length ? `<ul class="cons">${cons.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}`;
}

const powerName = (w) => `${w.oddity ? nm.rarity('unique') : nm.rarity(w.rarity)} ${nm.trait(w.trait)}`;
// A weapon's grade is its power's rarity: common, rare, legendary (an
// oddity is one of a kind). None before it has a power.
// What kind of weapon to call it: a one-of-a-kind weapon is a relic, not its
// weapon type (the Buster Sword fights like a sword, but it's a relic).
const ODDITY_CLASS = 'relic';
const kindLabel = (w) => (w.oddity ? tx('kind.relic') : nm.type(w.type).toLowerCase());
// A relic is one of a kind: the player's copy, if they've already found it.
const ownedRelic = (key) => (key ? store.data.weapons.find((w) => w.oddity === key) || null : null);
const rarityKey = (w) => (!TRAITS[w.trait] ? null : w.oddity ? 'unique' : RARITY[w.rarity] ? w.rarity : 'common');
const rarityLabel = (w) => (rarityKey(w) ? nm.rarity(rarityKey(w)) : '');
function setRarityBadge(el, w) {
	const k = rarityKey(w);
	el.hidden = !k;
	if (!k) return;
	el.className = `${el.className.replace(/\s*is-(common|rare|legendary|unique)/g, '')} is-${k}`;
	el.textContent = rarityLabel(w);
}
// A weapon's grade for its thumb frame and label; none for a cloaked relic or a record without a power.
const gradeOf = (rec, cloaked) => (cloaked || !rec ? '' : rarityKey({ trait: rec.trait, rarity: rec.rarity, oddity: rec.oddity || rec.relic }) || '');
const framed = (svg, k) => `<span class="rarity-frame${k ? ` is-${k}` : ''}">${svg}</span>`;
function rarityStamp(rec, cloaked) {
	const k = gradeOf(rec, cloaked);
	return k ? `<span class="rarity-badge is-${k}">${esc(nm.rarity(k))}</span>` : '';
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
	$('quench-counter').setAttribute('aria-label', left > 0 ? tx('quench.flasks', { left, total }) : tx('quench.none'));
	const box = $('liquids');
	box.innerHTML = '';
	for (const [key, l] of Object.entries(LIQUIDS)) {
		const loves = !!draft.stats.affinity?.[l.grants];
		const b = document.createElement('button');
		b.className = `liquid${draft.liquid === key && draft.trait ? ' is-last' : ''}`;
		b.setAttribute('role', 'radio');
		b.setAttribute('aria-checked', String(benchLiquid === key));
		b.style.setProperty('--power', powerInk(l.grants));
		b.style.setProperty('--liquid', l.tint);
		b.innerHTML = `${powerIcon(l.grants)}<span class="liquid-name">${nm.liquid(key)}</span><span class="liquid-power">${nm.trait(l.grants)}${loves ? ` <b title="${tx('liquid.loves')}">★</b>` : ''}</span>`;
		b.setAttribute('aria-label', tx('liquid.aria', { liquid: nm.liquid(key), power: nm.trait(l.grants), love: loves ? tx('liquid.ariaLove') : '' }));
		b.addEventListener('click', () => {
			benchLiquid = key;
			quenchView?.setLiquid(l.tint);
			renderQuench();
		});
		box.appendChild(b);
	}
	renderLiquidCard(left);
	renderEmpowerBar();
	$('quench-help').innerHTML = tx('quench.help');
	// The power lives on the smithy as a stamp, top left; tap to see it.
	$('trait-card').hidden = true;
	renderPowerBadge();
	// The smithy: mount it once; keep the weapon while it's the same draft.
	mount3d($('quench-stage'), ensureQuenchView(), () => {
		if (current !== 'empower' || draft.step !== 'quench') return;
		quenchView.setLiquid(LIQUIDS[benchLiquid].tint);
		// While you're choosing, the tub keeps showing the new roll.
		if (draft.roll && quenchView.record?.outline === draft.outline) return;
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

// The chosen liquid: what it grants, in plain words, and your odds.
function renderLiquidCard(left) {
	const key = benchLiquid;
	const l = LIQUIDS[key];
	const odds = quenchOdds(key, draft.stats, draft.used[key] || 0);
	const common = 1 - odds.rare, rare = odds.rare - odds.legendary, legendary = odds.legendary;
	const seg = (k, v, label) => `<span class="odds-seg is-${k}" style="flex-grow:${Math.max(0.001, v)}" title="${label} ${pct(v)}"></span>`;
	const lb = { common: nm.rarity('common'), rare: nm.rarity('rare'), legendary: nm.rarity('legendary') };
	const gripMat = MATERIALS[draft.colours.grip] ? nm.material(draft.colours.grip).toLowerCase() : tx('part.grip').toLowerCase();
	const keep = draft.trait && left > 0 ? tx('liquid.keep', { cur: powerName(draft), knows: draft.used[key] ? tx('liquid.knows') : '' }) : '';
	$('liquid-card').style.setProperty('--power', powerInk(l.grants));
	$('liquid-card').style.setProperty('--liquid', l.tint);
	$('liquid-card').innerHTML = `
		<p class="liquid-head"><span class="drop" aria-hidden="true"></span><b>${nm.liquid(key)}</b> <span class="arrow">${tx('liquid.gives')}</span> <span class="power-chip">${powerIcon(l.grants)}${nm.trait(l.grants)}</span></p>
		<p class="liquid-blurb">${esc(nm.blurb(l.grants))}</p>
		<div class="odds" aria-label="${tx('liquid.odds', { c: pct(common), r: pct(rare), l: pct(legendary) })}">
			<span class="odds-bar">${seg('common', common, lb.common)}${seg('rare', rare, lb.rare)}${seg('legendary', legendary, lb.legendary)}</span>
			<span class="odds-key"><span>${lb.common} ${pct(common)}</span><span>${lb.rare} ${pct(rare)}</span><span>${lb.legendary} ${pct(legendary)}</span></span>
		</div>
		${odds.bonus > 1.005 ? `<p class="liquid-love">${tx('liquid.love', { mat: gripMat, pct: pct(odds.bonus - 1) })}</p>` : ''}
		${keep ? `<p class="liquid-what">${esc(keep)}</p>` : ''}`;
}

// The bottom bar here: Back, the quench button (on its step, while quenches are left), and Next once there's a power.
function renderEmpowerBar() {
	const quenching = draft.step === 'quench';
	const waiting = quenching && (!!quenchView?.busy || !!draft.roll);
	const go = $('quench-go'), next = $('step-next');
	go.hidden = !quenching || quenchesLeft() <= 0;
	go.classList.toggle('btn-primary', !draft.trait);
	if (!go.hidden) go.textContent = draft.trait ? tx('liquid.rebtn') : tx('liquid.btn', { liquid: nm.liquid(benchLiquid) });
	go.disabled = waiting;
	next.hidden = quenching && !draft.trait;
	next.disabled = !stepDone(draft.step) || waiting;
}

// The stamp: the armory's rubber stamp with the power's icon and name, and its
// grade under it, all in the grade's ink. An oddity-type draft is one of a
// kind here, named or not.
const stampGrade = (w) => gradeOf({ ...w, oddity: w.oddity || w.type === 'oddity' });
const stampHtml = (w) => `<span class="power-stamp is-${stampGrade(w)}"><span class="stamp-ink">${powerIcon(w.trait)}<span><b>${nm.trait(w.trait)}</b><small>${nm.rarity(stampGrade(w))}</small></span></span></span>`;
// The strength bar: common, rare and legendary zones, and a pin where this
// roll landed. It ends at the most a grip that loves the power can reach.
const STRENGTH_TOP = (STRENGTH.min + STRENGTH.span) * 1.2;
const strengthAt = (x) => Math.max(0, Math.min(100, (100 * (x - STRENGTH.min)) / (STRENGTH_TOP - STRENGTH.min)));
function zoneBar(w, { labels = false, at } = {}) {
	const st = w.strength ?? RARITY[w.rarity].power;
	const zones = [['common', STRENGTH.min, RARITY.rare.from], ['rare', RARITY.rare.from, RARITY.legendary.from], ['legendary', RARITY.legendary.from, STRENGTH_TOP]]
		.map(([k, from, to]) => [k, strengthAt(to) - strengthAt(from)]);
	return `
		<div class="zone-bar" role="meter" aria-valuemin="${STRENGTH.min}" aria-valuemax="${STRENGTH_TOP}" aria-valuenow="${st}" aria-label="${tx('power.strength', { n: nm.rarity(stampGrade(w)) })}">
			<span class="zone-track"><span class="odds-bar">${zones.map(([k, v]) => `<span class="odds-seg is-${k}" style="flex-grow:${v}"></span>`).join('')}</span><i class="zone-pin" style="left:${strengthAt(at ?? st)}%"></i></span>
			${labels ? `<span class="zone-words" aria-hidden="true">${zones.map(([k, v]) => `<span style="flex-grow:${v}">${nm.rarity(k)}</span>`).join('')}</span>` : ''}
		</div>`;
}
// The power card: the stamp, what it does, then where the roll landed.
// shown: where the pin is now (the quench modal slides it into place).
function powerCardHtml(w, shown = null) {
	const { fx, potency } = traitFx(w);
	const st = w.strength ?? RARITY[w.rarity].power;
	// The stamp is the headline: the power and its grade. No title repeating it.
	return `
		${stampHtml(w)}
		<div class="power-side">
			<p class="power-kind">${tx('power.kind', { kind: nm.traitKind(w.trait), from: LIQUIDS[w.liquid] ? nm.liquid(w.liquid) : tx('power.tub') })}</p>
			${prosCons(describeL(fx, potency))}
		</div>
		${zoneBar(w, { labels: true, at: shown })}
		${Math.abs(potency - st) > 0.005 ? `<p class="power-help">${tx(WIELDERS[w.wielder] ? 'power.arenaFighter' : 'power.arenaGrip')}</p>` : ''}`;
}

// ---- the quench result: a card that says what the liquid gave ----

const quenchModal = $('quench-modal');

function renderPowerBadge() {
	const b = $('power-badge');
	b.hidden = !draft.trait || quenchModal.open;
	if (!draft.trait) return;
	const r = draft.type === 'oddity' ? nm.rarity('unique') : nm.rarity(draft.rarity);
	b.innerHTML = stampHtml(draft);
	b.setAttribute('aria-label', tx('power.badge', { r, power: nm.trait(draft.trait) }));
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

// After a re-quench: the kept power beside the new roll, with a button under each.
function quenchChoiceHtml() {
	const now = draft, rolled = { ...draft, ...draft.roll };
	const strength = (w) => +(w.strength ?? RARITY[w.rarity]?.power ?? 1).toFixed(2);
	const diff = +(strength(rolled) - strength(now)).toFixed(2);
	const column = (w, head, note = '') => {
		const { fx, potency } = traitFx(w);
		return `<section class="pick-col">
			<p class="card-eyebrow">${head}</p>
			${stampHtml(w)}
			${zoneBar(w)}
			${note}
			${prosCons(describeL(fx, potency))}
		</section>`;
	};
	const note = diff ? `<p class="pick-diff ${diff > 0 ? 'is-up' : 'is-down'}">${tx(diff > 0 ? 'quench.stronger' : 'quench.weaker')}</p>` : '';
	return `<div class="quench-pick">
		${column(now, tx('quench.now'))}
		${column(rolled, tx('quench.new'), note)}
		<button class="btn${diff > 0 ? '' : ' btn-primary'}" data-action="quench-keep">${tx('quench.keep')}</button>
		<button class="btn${diff > 0 ? ' btn-primary' : ''}" data-action="quench-take">${tx('quench.take')}</button>
	</div>`;
}

// The modal's contents: a quench's result, or the choice after a re-quench.
function fillQuenchModal(shown = null) {
	const choosing = !!draft.roll;
	quenchModal.classList.toggle('is-choice', choosing);
	quenchModal.querySelector('.modal-close').hidden = choosing;
	$('quench-modal-title').textContent = choosing ? tx('quench.retitle') : tx('quench.title');
	quenchModal.style.setProperty('--power', powerInk((draft.roll || draft).trait));
	$('quench-result').innerHTML = choosing ? quenchChoiceHtml() : powerCardHtml(draft, shown);
}

function openQuenchModal() {
	const st = draft.strength ?? 1;
	fillQuenchModal(STRENGTH.min);
	const result = $('quench-result');
	const left = quenchesLeft();
	$('quench-left').textContent = ''; // the flasks already show how many are left
	$('quench-left').hidden = true;
	void left;
	if (!quenchModal.open) {
		quenchModal.showModal();
		$('power-badge').hidden = true;
		badgeMorph(quenchModal, true);
	}
	if (draft.roll) return; // the choice shows its numbers at once
	// The pin slides to where the roll landed.
	const pin = result.querySelector('.zone-pin');
	const t0 = performance.now();
	const step = (now) => {
		const k = reducedMotion() ? 1 : Math.min(1, (now - t0) / 700);
		const v = STRENGTH.min + (st - STRENGTH.min) * (1 - (1 - k) ** 3);
		pin.style.left = `${strengthAt(v)}%`;
		if (k < 1) requestAnimationFrame(step);
	};
	requestAnimationFrame(step);
}

let closing = false;
async function closeQuenchModal() {
	if (!quenchModal.open || closing || draft?.roll) return; // a choice has to be made first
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
quenchModal.addEventListener('close', () => {
	renderEmpower();
	// A second Esc can force the dialog shut: the choice comes straight back.
	if (draft?.roll && current === 'empower') openQuenchModal();
});
// Esc shrinks it back into the stamp too.
quenchModal.addEventListener('cancel', (e) => { e.preventDefault(); closeQuenchModal(); });

// Tap the smithy mid-plunge to skip to the result.
$('quench-stage').addEventListener('click', (e) => {
	if (e.target.closest('.power-badge')) return;
	if (quenchView?.busy) quenchView.skip();
});

function quench(liquid) {
	if (quenchesLeft() <= 0 || quenchView?.busy || draft.roll) return;
	const q = rollQuench(liquid, draft.stats, Math.random, draft.used[liquid] || 0);
	const rolled = { trait: q.trait, strength: q.strength, rarity: q.rarity, liquid };
	draft.used[liquid] = (draft.used[liquid] || 0) + 1;
	draft.quenches += 1;
	// A first quench applies at once; a re-quench waits beside the old power until you pick.
	if (draft.trait) draft.roll = rolled;
	else {
		Object.assign(draft, rolled);
		if (!draft.customName) draft.name = '';
	}
	const mine = draft;
	// A weapon left mid-plunge and picked up again is a new object, but still waits for its choice.
	const done = () => { renderEmpower(true); if (draft === mine || draft.roll) openQuenchModal(); };
	// Plunge it in the smithy; the result card opens once it's out.
	if (stage?.view === quenchView && quenchView?.weapon) {
		quenchView.quench(draft.roll ? { ...draft, ...draft.roll } : draft, done);
		renderEmpower();
	} else done();
	keepDraft(); // a quench is spent even if the page closes now
}

// Keep the old power, or take the re-quench's.
function settleQuench(take) {
	if (!draft.roll) return;
	if (take) {
		Object.assign(draft, draft.roll);
		if (!draft.customName) draft.name = '';
	}
	delete draft.roll;
	keepDraft();
	closeQuenchModal();
}

// A step turned: its panel comes in from the side it's on.
function enterStep(was) {
	const d = STEPS.indexOf(draft.step) - STEPS.indexOf(was);
	if (d) enter(document.querySelector(`[data-panel="${draft.step}"]`), Math.sign(d) * 22);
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
				<span class="blesser-name">${nm.blesser(o.blesser)}</span>
				<span class="blesser-gift">${blessingIcon(o.blessing)} ${nm.blessing(o.blessing)}</span>
				${prosCons(describeL(b.fx))}
			</span>`;
		el.setAttribute('aria-label', tx('bless.aria', { who: nm.blesser(o.blesser), gift: nm.blessing(o.blessing) }));
		el.addEventListener('click', () => chooseBlesser(o));
		box.appendChild(el);
	}
	// Portraits need the fighter models; draw them once they arrive.
	if (missing) threeReady.then((ok) => ok && preloadRigs?.().then(() => current === 'empower' && draft.step === 'blessing' && renderBlessings()).catch(() => {}));
	// While the rite plays, its name sits in the middle of the scene.
	const rite = blessView?.rig?.script;
	$('bless-note').hidden = !rite;
	if (rite) $('bless-note').textContent = tx('bless.note', { who: BLESSERS[draft.blesser] ? nm.blesser(draft.blesser) : tx('bless.someone') });
	mount3d($('bless-stage'), ensureBlessView(), () => {
		if (current !== 'empower' || draft.step !== 'blessing') return;
		if (blessView.record !== draft) {
			blessView.setWeapon(draft);
			const who = BLESSERS[draft.blesser];
			if (who && blessView.setBlesser(draft.blesser, who.look)) { blessView.glow.set(who.glow); blessView.blessedGlow = blessView.glow.clone(); }
		}
	}, $('bless-fallback'));
}

const BLESS_SOUNDS = ['priest', 'nun', 'angel', 'divine', 'devil', 'hercules'].map((k) => `bless-${k}`);

function ensureBlessView() {
	if (!blessView && mod3d) {
		blessView = new mod3d.BlessView();
		// Each blesser's sound lands with the light ray (the rite's flare).
		blessView.onSound = (kind, key) => {
			if (kind !== 'bless' || current !== 'empower') return;
			if (BLESS_SOUNDS.includes(`bless-${key}`)) sfx.play(`bless-${key}`, { volume: 0.75, detune: 0 });
		};
		sfx.preload(BLESS_SOUNDS);
	}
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
	const { pros, cons } = describeL(b.fx);
	const t = $('bless-toast');
	t.style.setProperty('--glow', who.glow);
	t.innerHTML = `<span class="toast-icon" aria-hidden="true">${blessingIcon(o.blessing)}</span><span class="toast-text"><b>${esc(nm.blessing(o.blessing))}</b><small>${esc(tx('bless.toast', { who: nm.blesser(o.blesser), list: [...pros, ...cons].join(tx('sep.list')) }))}</small></span>`;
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
// `ranked`: { slot, opponent } when the chosen fighter will carry a ranked entry into a rated duel.
function chooseFighter(rec, foe = null, back = 'armory', entrySlot = null, ranked = null) {
	// const own = entrySlot != null && WIELDERS[rec.wielder] ? rec.wielder : null;
	// The entry's stored fighter is for when it is attacked; picking for a duel or editing the entry starts from the chooser's normal default.
	const own = null;
	pending = { rec, foe, back, entrySlot, ranked, key: own || (store.data.lastFighter && WIELDERS[store.data.lastFighter] ? store.data.lastFighter : WIELDER_KEYS[0]) };
	show('fighter');
	fighterSub();
	renderWielders(true);
}

function fighterSub() {
	if (!pending) return;
	const against = pending.foe ? tx('fighter.against', { foe: nm.wielder(pending.foe.wielder) }) : '';
	$('fighter-sub').textContent = tx('fighter.sub', { name: nm.weapon(pending.rec), against });
}

// A fighter's face for the round icons: the head-and-shoulders portrait when the
// rigs are loaded, else the role's first letter (and a redraw once they arrive).
let facesAsked = false;
function faceInner(key) {
	const pic = stage && mod3d && WIELDERS[key] ? mod3d.portrait(stage, WIELDERS[key].look) : null;
	if (pic) return `<img class="face-img" src="${pic}" alt="">`;
	if (!facesAsked) {
		facesAsked = true;
		threeReady.then((ok) => ok && preloadRigs?.().then(() => {
			facesAsked = false;
			if (current === 'duels') renderDuels();
			else if (current === 'fighter') renderWielders();
		}).catch(() => { facesAsked = false; }));
	}
	return [...nm.role(key)][0];
}

function renderWielders(fresh = false) {
	if (!pending) return;
	const i = WIELDER_KEYS.indexOf(pending.key);
	const w = WIELDERS[pending.key];
	$('carousel-dots').innerHTML = WIELDER_KEYS.map((k, j) => `<span class="${j === i ? 'on' : ''}" style="--dot:${WIELDERS[k].look.body}"></span>`).join('');
	$('wielder-card').innerHTML = `
		<div class="wielder-head"><span class="choice-icon" style="--icon-bg:${w.look.body}">${faceInner(pending.key)}</span>
		<div class="wielder-id"><p class="choice-title">${nm.wielder(pending.key)}</p><!-- <p class="choice-sub">${tx('fighter.of', { role: nm.role(pending.key), i: i + 1, n: WIELDER_KEYS.length })}</p> --><p class="choice-sub">${nm.role(pending.key)}</p></div></div>
		${prosCons(describeL(w.fx))}
		${tx('mastery.' + pending.key) !== 'mastery.' + pending.key ? `<p class="choice-sub">${esc(tx('fighter.mastery', { what: tx('mastery.' + pending.key) }))}</p>` : ''}`;
	$('fighter-go').textContent = tx(pending.entrySlot != null ? 'fighter.goEntry' : 'fighter.go', { name: nm.wielder(pending.key) });
	shoutWielder(pending.key);
	mod3d?.preloadArena().catch(() => {}); // the stands fill while they choose
	if (!fresh && stage?.view === carouselView) carouselView.select(i);
	else mount3d($('carousel-stage'), carouselView, () => current === 'fighter' && carouselView.setWielders(WIELDER_KEYS, hydrate(pending.rec), i), $('carousel-fallback'));
}

// A fighter's shout when they come into view (debounced while you swipe past).
// Each fighter has their own voice (shout-, hurt- and fall-<key>); pitch is baked into the clips.
const WIELDER_SHOUT = Object.fromEntries(['knight', 'brute', 'mystic', 'monk', 'duelist'].map((k) => [k, { name: `shout-${k}`, rate: 1 }]));
let shoutTimer = 0;
function shoutWielder(key) {
	clearTimeout(shoutTimer);
	const s = WIELDER_SHOUT[key];
	if (!s) return;
	sfx.preload(Object.values(WIELDER_SHOUT).map((v) => v.name));
	shoutTimer = setTimeout(() => { if (current === 'fighter' && pending?.key === key) sfx.play(s.name, { volume: 0.7, rate: s.rate, detune: 0.02 }); }, 280);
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
let inspectEntry = null; // { rec, local }: the weapon view opened from a ranked entry

// The weapon's make-up as labelled rows: its power, its blessing, what it's
// made of. (Fighters aren't part of a weapon: they're chosen per duel.)
function kitChips(w) {
	const rows = [];
	// The power by name only; its rarity is the badge on the stage.
	if (TRAITS[w.trait]) rows.push([tx('kit.power'), `<span class="kit-chip is-trait" style="--chip:${powerInk(w.trait)}">${nm.trait(w.trait)}</span>`]);
	if (BLESSINGS[w.blessing]) rows.push([tx('kit.blessing'), `<span class="kit-chip is-mat">${blessingIcon(w.blessing)}${nm.blessing(w.blessing)}${BLESSERS[w.blesser] ? ` <small>${tx('kit.from', { who: nm.blesser(w.blesser).replace(/^The /, 'the ') })}</small>` : ''}</span>`]);
	if (ODDITY_BONUSES[w.bonus]) rows.push([tx('kit.oddity'), `<span class="kit-chip">✧ ${nm.bonus(w.bonus)}</span>`]);
	rows.push([tx('kit.made'), ['head', 'haft', 'grip'].map((p) => `<span class="kit-chip is-mat">${materialIcon(w.colours[p])}${MATERIALS[w.colours[p]] ? nm.material(w.colours[p]) : ''} <small>${nm.part(p, w.type)}</small></span>`).join('')]);
	return rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

function kitDetails(w) {
	const parts = [];
	if (TRAITS[w.trait]) {
		const { fx, potency } = traitFx(w);
		parts.push(`<h3>${powerName(w)}</h3>${prosCons(describeL(fx, potency))}`);
	}
	if (BLESSINGS[w.blessing]) parts.push(`<h3>${nm.blessing(w.blessing)}</h3>${prosCons(describeL(BLESSINGS[w.blessing].fx))}`);
	if (ODDITY_BONUSES[w.bonus]) parts.push(`<h3>${nm.bonus(w.bonus)}</h3>${prosCons(describeL(ODDITY_BONUSES[w.bonus].fx))}`);
	const pure = pureOf(w.colours);
	parts.push(`<h3>${tx('kit.materials')}</h3><ul class="pros">${['head', 'haft', 'grip'].map((p) => `<li>${nm.material(w.colours[p])} ${nm.part(p, w.type)}${tx('sep.colon')}${PART_ROLE[p](MATERIALS[w.colours[p]])}</li>`).join('')}</ul>${pure ? `<p>${pureLine(pure)}</p>` : ''}`);
	return parts.join('');
}

function fightNumbers(w) {
	// The weapon's own numbers, before any fighter's knack.
	const s = fightSummary({ ...w, wielder: null });
	const rows = [
		[tx('num.damage'), s.damage.toFixed(0)],
		[tx('num.swings'), s.perSecond.toFixed(2)],
		[tx('num.health'), Math.round(s.hp)],
		[nm.aspect('crit'), pct(s.crit)],
		[nm.aspect('block'), pct(s.block)],
		[nm.aspect('reach'), `${s.reach.toFixed(1)} m`],
		[tx('num.lasts'), s.integrity === Infinity ? '∞' : tx('fmt.blows', { v: s.integrity })],
		[tx('num.dodge'), pct(s.dodge)],
	];
	return rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

function renderShowcase(w, remount = true) {
	const isNew = showcaseMode === 'new';
	$('showcase-back').hidden = isNew;
	const rec = $('record-line');
	rec.hidden = isNew;
	if (!isNew) {
		if (!inspectEntry) w = recordOf(w);
		const wins = w.wins || 0, losses = w.losses || 0;
		rec.innerHTML = wins + losses
			? `<span class="rec-w">${tx(wins === 1 ? 'rec.win.one' : 'rec.win.other', { n: wins })}</span><span class="rec-l">${tx(losses === 1 ? 'rec.loss.one' : 'rec.loss.other', { n: losses })}</span><span class="rec-rate">${tx('rec.rate', { p: Math.round((100 * wins) / (wins + losses)) })}</span>`
			: `<span class="rec-none">${tx('rec.none')}</span>`;
	}
	// Inspecting: just the back arrow up top; the name says what this is.
	$('showcase-title').textContent = isNew ? tx('show.behold') : '';
	$('showcase-title').hidden = !isNew;
	$('showcase-type').textContent = kindLabel(w);
	setRarityBadge($('showcase-rarity'), w);
	// An oddity's name is its own: shown, never edited.
	$('name-field').hidden = !isNew || !!w.oddity;
	$('showcase-name').hidden = isNew && !w.oddity;
	$('showcase-name').textContent = nm.weapon(w);
	$('showcase-new').hidden = !isNew;
	$('showcase-inspect').hidden = isNew || (!!inspectEntry && !inspectEntry.local);
	$('showcase-melt').hidden = $('showcase-inspect').hidden;
	$('kit').innerHTML = kitChips(w);
	$('fight-numbers').innerHTML = fightNumbers(w);
	$('kit-details').innerHTML = kitDetails(w) + (isNew ? '' : `<h3>${tx('kit.record')}</h3><p>${tx('kit.winsLosses', { w: w.wins || 0, l: w.losses || 0 })}</p>`);
	// A relic has its own tune here, and a button to mute it.
	const tune = ODDITIES[w.oddity]?.scene?.music || null;
	sfx.music(tune, { volume: 0.18 });
	$('showcase-music').hidden = !tune;
	if (remount) mount3d($('showcase-stage'), showcaseView, () => current === 'showcase' && showcaseView.setWeapon(w), $('showcase-fallback'));
}

function goShowcase() {
	showcaseMode = 'new';
	if (!draft.name) draft.name = randomNameL(draft.type, draft.trait);
	show('showcase');
	$('name').value = draft.name;
	renderShowcase(draft);
}

function inspect(id) {
	const rec = store.data.weapons.find((w) => w.id === id);
	if (!rec) return;
	showcaseMode = 'inspect';
	inspectId = id;
	inspectEntry = null;
	show('showcase');
	renderShowcase(hydrate(rec));
}

// A ranked entry's weapon view: the armory's own record when it still exists,
// else the entry as the server holds it.
function inspectEntryWeapon(slot) {
	const c = slotChamp(slot);
	if (!c?.record) return;
	const local = store.data.weapons.find((w) => sameEntry(c, w));
	showcaseMode = 'inspect';
	inspectId = local ? local.id : null;
	inspectEntry = { rec: { ...c.record, wins: c.wins || 0, losses: c.losses || 0 }, local: !!local };
	show('showcase');
	// Opened from a ranked entry: show the ladder's record (defences count there) so both views tally.
	renderShowcase(hydrate(local ? { ...local, wins: c.wins || 0, losses: c.losses || 0 } : inspectEntry.rec));
}

$('name').addEventListener('input', (e) => {
	draft.name = e.target.value;
	draft.customName = true;
});

function saveDraft() {
	// Never a second copy of a relic: the one already owned stands.
	const have = draft.oddity && ownedRelic(draft.oddity);
	if (have && have.id !== draft.id) { dropDraft(); return have; }
	draft.name = draft.oddity ? ODDITIES[draft.oddity].name : ($('name').value || '').trim() || randomNameL(draft.type, draft.trait);
	const rec = {
		id: draft.id || `w${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
		name: draft.name, type: draft.type, outline: draft.outline, grip: draft.grip,
		ring: draft.ring, mirror: draft.mirror, sheet: draft.sheet, colours: draft.colours, bands: draft.bands,
		trait: draft.trait, strength: draft.strength, rarity: draft.rarity, bonus: draft.bonus, blessing: draft.blessing, blesser: draft.blesser || null, wielder: null,
		oddity: draft.oddity || null,
		wins: draft.wins || 0, losses: draft.losses || 0, created: draft.created || Date.now(),
		customName: !!draft.customName, // typed by the player: never translated
	};
	draft.id = rec.id;
	draft.created = rec.created;
	const list = store.data.weapons;
	const i = list.findIndex((w) => w.id === rec.id);
	if (i >= 0) list[i] = { ...list[i], ...rec, wins: list[i].wins, losses: list[i].losses };
	else list.push(rec);
	store.save();
	dropDraft();
	return list.find((w) => w.id === rec.id);
}

// -------------------------------------------------------------- arena ---

let fight = null;
let fightRaf = 0;
let duel = null; // { playerId, foe, player, opp, wielder }
let duelRun = 0; // counts duels, so one that was left never carries on
let finishNow = null; // a decided fight still being celebrated

// ---- the arena clock: it runs double at 2×, and leaving drops its timers ----
const arenaRate = () => (store.data.fastFight ? 2 : 1);
let arenaTimers = [], arenaRaf = 0, arenaLast = 0;
function arenaTick(now) {
	const step = (Math.min(100, Math.max(0, now - arenaLast))) * arenaRate();
	arenaLast = now;
	arenaRaf = 0;
	for (const t of arenaTimers) t.left -= step;
	// A callback may add or drop timers: one that's gone from the list doesn't run.
	for (const t of arenaTimers.filter((x) => x.left <= 0)) {
		if (!arenaTimers.includes(t)) continue;
		arenaCancel(t);
		t.fn();
	}
	if (!arenaRaf && arenaTimers.length) arenaRaf = requestAnimationFrame(arenaTick);
}
function arenaLater(fn, ms) {
	const timer = { fn, left: ms };
	arenaTimers.push(timer);
	if (!arenaRaf) {
		arenaLast = performance.now();
		arenaRaf = requestAnimationFrame(arenaTick);
	}
	return timer;
}
const arenaWait = (ms) => new Promise((r) => arenaLater(r, ms));
function arenaCancel(timer) { arenaTimers = arenaTimers.filter((x) => x !== timer); }
function clearArenaTimers() {
	cancelAnimationFrame(arenaRaf);
	arenaRaf = 0;
	arenaTimers = [];
}
function syncArenaRate() {
	if (stage) stage.rate = current === 'arena' ? arenaRate() : 1;
}

// The speed button, on the arena stage: its label is the speed now.
function speedLabel() {
	const b = $('fight-speed'), n = store.data.fastFight ? 2 : 1;
	b.textContent = `${n}×`;
	b.setAttribute('aria-label', tx('arena.speed', { n }));
	b.setAttribute('aria-pressed', String(!!store.data.fastFight));
}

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

// `ranked` (online duels only): { seed, cloaked, result, owner } — the Worker's
// seed makes this replay the very fight it decided.
async function startDuel(playerRec, foe, wielder = playerRec.wielder, ranked = null) {
	foe = foe || pick(rosterFor(playerRec));
	const player = hydrate({ ...playerRec, wielder });
	const opp = foe.weapon;
	duel = { playerId: ranked ? null : playerRec.id, foe, player, opp, wielder, ranked, cloaked: !!(ranked?.cloaked || foe.cloaked) };
	show('arena');
	const run = ++duelRun; // after show(), which may stop the duel before
	syncArenaRate();
	speedLabel();
	resetFx();
	$('hp-who-0').textContent = WIELDERS[wielder] ? nm.wielder(wielder) : tx('arena.someone');
	$('hp-who-1').textContent = WIELDERS[foe.wielder] ? nm.wielder(foe.wielder) : tx('arena.challenger');
	$('hp-name-0').textContent = nm.weapon(player);
	$('hp-name-1').textContent = duel.cloaked ? tx('online.hidden') : nm.weapon(opp);
	$('log').innerHTML = '';
	$('bursts').innerHTML = '';
	crowdReset();
	stopSettle();
	const who = (w) => `${WIELDERS[w.wielder] ? nm.role(w.wielder) : tx('arena.someone')}${w.trait ? ` · ${nm.trait(w.trait)}` : ''}`;
	$('arena-kit').textContent = `${who(player)}  vs  ${duel.cloaked ? (WIELDERS[opp.wielder] ? nm.role(opp.wielder) : tx('arena.someone')) : who(opp)}`;
	// Ranked: the Worker's seed, so this plays out the fight it already decided.
	duelEvents = [];
	duelRng = ranked ? ranked.seed : Date.now() & 0xffffff;
	fight = createFight(player, opp, duelRng);
	hpHold = [null, null];
	updateHud();
	const voices = [wielder, foe.wielder].filter((k) => WIELDER_SHOUT[k]).flatMap((k) => [`hurt-${k}`, `fall-${k}`]);
	sfx.preload([...ARENA_SOUNDS, ...voices, 'music-victory', 'music-defeat']);
	sfx.loop('crowd-ambience', { volume: 0.32 });
	// A colosseum or a temple courtyard, turn and turn about.
	arenaTurn = (arenaTurn + 1) % ARENA_KINDS.length;
	const ok = await mount3d($('arena-stage'), arenaView, () => { if (run !== duelRun) return; arenaView.setFighters(player, opp, fight, ARENA_KINDS[arenaTurn]); arenaView.setCloaked?.(1, duel.cloaked); });
	if (current !== 'arena' || run !== duelRun) return;
	syncArenaRate(); // the 3D may only just have loaded
	// (Was: a '3D unavailable' log line; it also fired when a setup step threw while the 3D arena still showed.)
	// if (!ok) logLine({ icon: '·', text: tx('arena.noGl') }, -1);
	await reveal(foe);
	if (current !== 'arena' || run !== duelRun) return;
	await countdown();
	if (current !== 'arena' || run !== duelRun) return;
	crowdSay('start', 1, true);
	runFight();
}

// The challenger draws: their weapon's name, type and whose forge it came from.
async function reveal(foe) {
	const el = $('countdown');
	const w = foe.weapon;
	const yours = !!foe.source.armory;
	el.classList.add('is-reveal');
	el.innerHTML = `<span class="reveal-card"><small>${esc(tx('arena.draws', { name: nm.wielder(foe.wielder) }))}</small><b></b><em>${esc(kindLabel(w))}${w.trait ? ` · ${esc(nm.trait(w.trait))}` : ''}${yours ? tx('arena.yours') : ''}</em></span>`;
	el.querySelector('b').textContent = nm.weapon(w);
	if (duel?.cloaked) {
		// An unowned relic stays under its cloth until it falls.
		el.querySelector('b').textContent = tx('online.hidden');
		el.querySelector('em').textContent = tx('kind.relic');
	}
	sfx.play('clash', { volume: 0.5, rate: 0.8 });
	await arenaWait(reducedMotion() ? 900 : 1700);
	el.classList.remove('is-reveal');
	el.textContent = '';
}

async function countdown() {
	const el = $('countdown');
	const go = tx('arena.fight');
	const steps = reducedMotion() ? [go] : ['3', '2', '1', go];
	for (const s of steps) {
		if (current !== 'arena') return;
		el.textContent = s;
		await arenaWait(s === go ? 500 : 600);
	}
	el.textContent = '';
}

function runFight() {
	let last = performance.now();
	let acc = 0;
	// const STEP = 1 / 60;
	// const STEP = 1 / 30;
	const STEP = SIM_DT; // the same step as simulate() on the Worker (single source in onecraft-rules.js)
	const names = [nm.weapon(duel.player), duel.cloaked ? tx('online.hidden') : nm.weapon(duel.opp)];
	const loop = (now) => {
		if (!fight) return;
		acc += Math.min(0.1, (now - last) / 1000) * arenaRate();
		last = now;
		// Hit-stop: the duel pauses for a few frames when a blow lands.
		if (arenaView?.frozen()) acc = 0;
		while (acc >= STEP && !fight.over && !arenaView?.frozen()) {
			acc -= STEP;
			const pre = [fight.f[0].hp, fight.f[1].hp];
			const evs = stepFight(fight, STEP);
			for (const e of evs) { duelEvents.push(e); onFightEvent(e, names); }
			holdHp(evs, pre);
		}
		if (fight.over && !arenaView?.cine?.kill) hpHold = [null, null]; // the final bar always matches the sim (a killing ultimate holds it until the blow)
		updateHud();
		if (fight.over) {
			const won = fight.winner === 0;
			const f = fight;
			fight = null;
			finishNow = () => endFight(won, f);
			// A cloaked relic is unveiled when it falls.
			if (won && duel.cloaked) { const kc = arenaView?.cine; if (kc?.kill && !kc.hit) (kc.after ||= []).push(() => arenaView?.revealRelic?.(1)); else arenaView?.revealRelic?.(1); }
			// The finishing blow plays out in slow motion.
			// (A killing blow runs its own cinematic in the view: hit-stop, slow motion, punch-in.)
			if (stage && !reducedMotion() && !arenaView?.finishing?.()) stage.timeScale = 0.3;
			// The ring celebrates first (orbit, confetti or rubbish, victory music),
			// then the arena blurs and the stamp ends it. It waits for the cinematic.
			const begin = () => {
				if (current !== 'arena') return;
				updateHud();
				if (arenaView?.finishing?.()) { fightRaf = requestAnimationFrame(begin); return; }
				startSettle(won, winnerSideOf(f));
				if (settle) settle.onEnd = () => endFight(won, f);
			};
			begin();
			return;
		}
		fightRaf = requestAnimationFrame(loop);
	};
	fightRaf = requestAnimationFrame(loop);
}

// ------------------------------------------------------------- sound ---

const ARENA_SOUNDS = ['swing', 'swing-heavy', 'swing-staff', 'clash', 'parry', 'parry-wood', 'thud', 'slice', 'chop', 'crowd-ambience', 'crowd-roar', 'status-burn', 'status-freeze', 'status-storm', 'status-poison', 'hit-blunt', 'hit-sword', 'hit-sword-crit', 'hit-axe', 'hit-axe-crit', 'hit-mace', 'hit-mace-crit', 'hit-wood', 'hit-pierce', 'hit-crit', 'ko-thump', 'break', 'bow-release', 'bow-crit', 'bow-flyby', 'dodge', 'anvil'];
const STATUS_SOUND = { burning: ['status-burn', 0.5], frozen: ['status-freeze', 0.55], 'struck by lightning': ['status-storm', 0.5], poisoned: ['status-poison', 0.4], cracked: ['break', 0.8] };
const BLADED = new Set(['sword', 'axe', 'spear', 'scythe']);
// What the arena hears: blades whoosh, ring off each other, bite or thud.
const WOODEN = new Set(['staff', 'bow']);
// A struck fighter groans just after the impact: always on a crit, now and then on a plain hit.
const lastGroan = {}; // wielder key → time of their last groan
function groan(key, voice = 'hurt', volume = 0.55) {
	if (!WIELDER_SHOUT[key]) return;
	lastGroan[key] = performance.now();
	sfx.play(`${voice}-${key}`, { volume, rate: 1.005, detune: 0.045, delay: 0.05 });
}
function arenaSound(kind, { type, shot, wood, foe, foeWood, by, foeKey, timeout, stab, soft: bounce } = {}) {
	const sharp = BLADED.has(type);
	// Metal only rings on metal: a bow, staff or wooden/bone head on either side makes it a knock.
	const soft = (t, w) => WOODEN.has(t) || !!w;
	const metalOnMetal = !soft(type, wood) && !soft(foe, foeWood);
	if (kind === 'swing') {
		// Heavy heads whoosh low, staves swish light; a bow's swing is the draw, so it stays silent (the release follows).
		// Unsharpened weapons (maces, staves, bows) all swing with the heavy swish, slowed a touch.
		if (type === 'bow') { /* the draw is silent; the release follows */ }
		else if (!sharp) sfx.play('dodge', { volume: 0.5, rate: 0.85, peak: 0.19 });
		else sfx.play('swing', { volume: 0.45, rate: 1.05, peak: 0.19 });
		// if (type === 'blunt') sfx.play('swing-heavy', { volume: 0.5 });
		// else if (type === 'staff') sfx.play('swing-staff', { volume: 0.4 });
		// else if (type !== 'bow') sfx.play('swing', { volume: 0.45, rate: 1.05 });
	}
	else if (kind === 'shot') {
		// Loosing: a fast whoosh for arrows and bolts, a sharp crack for guns.
		if (shot === 'bullet') sfx.play('chop', { volume: 0.8, rate: 1.6 });
		else if (shot === 'arrow') {
			sfx.play('bow-release', { volume: 0.7 });
			sfx.play('bow-flyby', { volume: 0.5, delay: 0.08 });
		}
		// A staff's bolt sounds of its element; an unquenched one gets the airy staff swish.
		else {
			const fb = fight?.f?.[by];
			const el = fb?.element === 'burn' ? 'status-burn' : fb?.element === 'frost' ? 'status-freeze' : fb?.element === 'venom' ? 'status-poison' : fb?.storm ? 'status-storm' : null;
			if (el) sfx.play(el, { volume: 0.45, rate: 1.15 });
			else sfx.play('swing-staff', { volume: 0.45 });
		}
		// else sfx.play('swing', { volume: 0.5, rate: 1.2 });
	}
	else if (kind === 'block') {
		if (metalOnMetal) sfx.play('clash', { volume: 0.75 });
		else {
			sfx.play('hit-wood', { volume: 0.8 });
			if (type === 'blunt' || foe === 'blunt') sfx.play('hit-blunt', { volume: 0.45 });
		}
	}
	else if (kind === 'parry') {
		if (metalOnMetal) sfx.play('parry', { volume: 0.95 });
		else sfx.play('parry-wood', { volume: 0.95 });
		sfx.play('dodge', { volume: 0.25, delay: 0.06 }); // the attacker is thrown off
		crowdRoar(0.35, 2);
	} else if (kind === 'hit' || kind === 'crit') {
		const big = kind === 'crit';
		// (The killing blow leaves the voice to the longer losing groan.)
		if (!fight?.over && (big || (Math.random() < 1 / 3 && performance.now() - (lastGroan[foeKey] ?? -900) >= 900))) groan(foeKey);
		// Each weapon family has its own body: blades slice or chop, maces crunch, staves knock, bows and spears thunk.
		// Sword/scythe, axe and mace land with their own flesh-hit clip as the main body (crits use the heavier take).
		const fleshy = { sword: 'sword', scythe: 'sword', axe: 'axe', blunt: 'mace' }[type];
		if (fleshy) {
			sfx.play('hit-' + fleshy + (big ? '-crit' : ''), { volume: big ? 0.95 : 0.8 });
			sfx.play('thud', { volume: big ? 0.15 : 0.08, rate: type === 'blunt' ? 0.85 : 1 });
			if (big && soft(type, wood)) sfx.play('hit-wood', { volume: 0.5 });
			if (big) crowdRoar(0.3, 2.5);
			return;
		}
		const body = type === 'blunt' ? 'hit-blunt' : type === 'staff' ? 'hit-wood' : type === 'spear' ? 'hit-pierce' : null; // bows land like the gun did: just the body thud
		// const body = type === 'blunt' ? 'hit-blunt' : type === 'staff' ? 'hit-wood' : (type === 'bow' || type === 'spear') ? 'hit-pierce' : null;
		if (sharp && type !== 'spear') sfx.play(type === 'axe' ? 'chop' : 'slice', { volume: big ? 0.9 : 0.7 });
		if (body) sfx.play(body, { volume: big ? 0.75 : 0.65 });
		sfx.play('thud', { volume: sharp || body ? (big ? 0.45 : 0.25) : big ? 1 : 0.8, rate: type === 'blunt' ? 0.85 : 1 });
		// The crit's heavy layer matches the weapon: only metal blades ring.
		if (big && type !== 'bow') sfx.play(type === 'blunt' ? 'hit-blunt' : (type === 'spear' ? 'hit-pierce' : (soft(type, wood) ? 'hit-wood' : 'hit-crit')), { volume: type === 'blunt' ? 0.9 : 0.55, rate: type === 'blunt' ? 0.85 : 1 });
		// A bow's crit adds the arrow's hard impact on top of the thud.
		if (big && type === 'bow') sfx.play('bow-crit', { volume: 0.8 });
		if (big) crowdRoar(0.3, 2.5);
	} else if (kind === 'ko') {
		// A knockout's thump waits for the body to land ('body-fall').
		if (timeout) sfx.play('ko-thump', { volume: 0.8 });
		else groan(foeKey, 'fall', 0.8);
		crowdRoar(0.6, 4);
	}
	else if (kind === 'weapon-drop') {
		// The loser's weapon lands: a blade sinks and rings, metal clanks, wood knocks; the bounce is quieter.
		const v = bounce ? 0.45 : 1;
		if (stab) { sfx.play('thud', { volume: 0.6 * v, rate: 0.9 }); sfx.play('anvil', { volume: 0.12 * v, rate: 1.4 }); }
		else if (wood || WOODEN.has(type)) sfx.play('hit-wood', { volume: 0.55 * v });
		else sfx.play('clash', { volume: 0.35 * v, rate: 0.9 });
	}
	else if (kind === 'body-fall') {
		if (bounce) sfx.play('thud', { volume: 0.35, rate: 0.8 });
		else sfx.play('ko-thump', { volume: 0.8 });
	}
	else if (kind === 'dodge') {
		// An arrow whistles past; anything else is a blade's whoosh.
		if (type === 'bow') sfx.play('bow-flyby', { volume: 0.5 });
		else sfx.play('dodge', { volume: 0.45 });
	}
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
		b.setAttribute('aria-label', muted ? tx('audio.unmuteMusic') : tx('audio.muteMusic'));
	}
});
// One mute for the game's sounds, remembered; every sound button shows it.
sfx.onMuteChange((muted) => {
	for (const b of document.querySelectorAll('[data-action="mute"]')) {
		b.setAttribute('aria-pressed', String(muted));
		b.setAttribute('aria-label', muted ? tx('audio.unmute') : tx('audio.mute'));
	}
});

function stopFight() {
	duelRun++;
	clearArenaTimers();
	// A reveal or countdown cut short never finishes, so clear it here.
	$('countdown').classList.remove('is-reveal');
	$('countdown').textContent = '';
	finishNow = null;
	hpHold = [null, null];
	cancelAnimationFrame(fightRaf);
	stopSettle();
	fight = null;
	if (stage) { stage.timeScale = 1; stage.rate = 1; }
}

// Run the rest of the fight at once and go to its result.
function skipFight() {
	if (current !== 'arena') return;
	let finish = finishNow;
	if (fight) {
		while (!fight.over) duelEvents.push(...stepFight(fight, SIM_DT));
		const f = fight;
		fight = null;
		finish = () => endFight(f.winner === 0, f);
	}
	if (!finish) return;
	finishNow = null;
	stopResultAudio(); // the victory loop and roar never run on over the result
	finish();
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

// ---------------------------------------------------------- settlement ---

// The side that won (0 = you, 1 = the challenger) from a finished fight.
const winnerSideOf = (f) => (f.winner === 0 || f.winner === 1 ? f.winner : 0);

let settle = null; // { el, raf, timers } while a finished fight is being settled

function stopSettle() {
	if (!settle) return;
	cancelAnimationFrame(settle.raf);
	for (const timer of settle.timers) arenaCancel(timer);
	settle.el?.remove();
	document.querySelector('[data-bind="arena-stage"]')?.classList.remove('is-settling', 'is-stomped');
	arenaView?.stopCelebrate?.();
	settle = null;
}

// Timeline (ms): 0 KO + victory audio + orbit + confetti/rubbish; the arena blurs
// BLUR_BEFORE ahead of the stamp (its fade takes 600); STAMP_AT the stamp slams
// onto the blurred arena and the music cuts; END_AFTER after the stamp the result
// screen takes over (reduced motion: no blur, short).
const SETTLE_STAMP_AT = 5000, SETTLE_BLUR_BEFORE = 700, SETTLE_END_AFTER = 2800;
function startSettle(won, winnerSide) {
	stopSettle();
	settle = { el: null, raf: 0, timers: [] };
	const calm = reducedMotion();
	const later = (fn, ms) => settle.timers.push(arenaLater(() => settle && fn(), ms));
	const stampAt = calm ? 300 : SETTLE_STAMP_AT;
	// t=0: the victory audio and the celebration begin together.
	if (won) {
		sfx.stop('music-victory', { fade: 0.05 });
		sfx.loop('music-victory', { volume: 0.35, fade: 0.05, bus: 'music' });
		clearTimeout(fanfareTimer);
		fanfareTimer = setTimeout(() => sfx.stop('music-victory', { fade: 1.5 }), 31000);
		crowdRoar(0.7, stampAt / 1000 + 0.3);
		arenaView?.celebrate?.(winnerSide);
		arenaView?.throwConfetti?.(winnerSide);
	} else {
		// No defeat music: a low thud and a muted crowd.
		sfx.play('thud', { volume: 0.6, rate: 0.5 });
		crowdRoar(0.25, stampAt / 1000 + 0.3);
		// (Was celebrate(winnerSide): the orbit always circles the player's fighter, lying KO'd.)
		arenaView?.celebrate?.(0, true);
		arenaView?.throwTrash?.(1 - winnerSide);
	}
	later(() => crowdSay(won ? 'win' : 'lose', 1, true), calm ? 100 : 700);
	// The stamp is the end of the celebration: the music fades out under it.
	later(() => {
		settleStamp(won);
		clearTimeout(fanfareTimer);
		sfx.stop('music-victory', { fade: 0.6 });
		sfx.stop('crowd-roar', { fade: 0.4 });
	}, stampAt);
	// The blur comes first, so the stamp lands sharp on a soft arena.
	if (!calm) later(() => document.querySelector('[data-bind="arena-stage"]')?.classList.add('is-settling'), stampAt - SETTLE_BLUR_BEFORE);
	later(() => current === 'arena' && settle.onEnd?.(), stampAt + (calm ? 800 : SETTLE_END_AFTER));
}

const SETTLE_INK = '#111';
const settleSvg = (body) => `<svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true" fill="none" stroke="${SETTLE_INK}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;
// Cartoon rubbish, no emoji: a tomato, a fish bone, an old boot, a paper ball.
const TRASH = [
	settleSvg('<circle cx="16" cy="18" r="11" fill="#e03a2f"/><path d="M9 10l7 4 7-4-4-1-3 2-3-2z" fill="#4caf50"/>'),
	settleSvg('<path d="M3 16h20M9 16l-2-7M9 16l-2 7M14 16l-2-6M14 16l-2 6M19 16l-1-4M19 16l-1 4" stroke-width="5"/><path d="M3 16h20M9 16l-2-7M9 16l-2 7M14 16l-2-6M14 16l-2 6M19 16l-1-4M19 16l-1 4" stroke="#f8f0de" stroke-width="2"/><circle cx="26" cy="16" r="4" fill="#f8f0de"/>'),
	settleSvg('<path d="M9 5h9v11l9 4v7H5V5z" fill="#8a5a33"/><path d="M5 24h22" stroke-width="2"/>'),
	settleSvg('<path d="M6 14l4-7 8-2 8 5 1 9-6 7-9 1-6-6z" fill="#f8f0de"/><path d="M10 12l6 3 5-3M12 22l5-6" stroke-width="1.5"/>'),
];
const CONFETTI = ['#f8f0de', '#d9352c', '#2f5fd0', '#ffd36a', '#9ae56a', '#ff8fb3'];

function settleStamp(won) {
	const stageEl = document.querySelector('[data-bind="arena-stage"]');
	if (!stageEl || !settle) return;
	const el = document.createElement('div');
	el.className = 'settle';
	el.setAttribute('aria-hidden', 'true');
	// The result screen's own stamp (same markup and classes), scaled up.
	const stamp = document.createElement('div');
	stamp.className = `result-stamp settle-result-stamp ${won ? 'is-win' : 'is-loss'}`;
	const title = document.createElement('div');
	title.className = 'result-title';
	title.textContent = tx(won ? 'result.victory' : 'result.defeat');
	stamp.appendChild(title);
	el.appendChild(stamp);
	stageEl.appendChild(el);
	// As big as fits with a margin each side; the tilt adds a little width.
	stamp.style.setProperty('--fit', Math.min(1.5, (el.clientWidth - 32) / (stamp.offsetWidth + stamp.offsetHeight * 0.13)).toFixed(3));
	settle.el = el;
	// A heavy stomp: camera shake and dust, a shaking window, a low double thud.
	arenaView?.stomp?.(1);
	if (!reducedMotion() && !store.data.noShake) {
		stageEl.classList.remove('is-stomped');
		void stageEl.offsetWidth;
		stageEl.classList.add('is-stomped');
	}
	sfx.play('thud', { volume: 1, rate: 0.6 });
	sfx.play('thud', { volume: 0.7, rate: 0.42, delay: 0.07 });
}

// A piece-by-piece physics loop shared by confetti and trash.
function settleParticles(host, pieces, step, duration) {
	const w = host.clientWidth, h = host.clientHeight;
	for (const p of pieces) host.appendChild(p.el);
	const t0 = performance.now();
	let last = t0;
	const tick = (now) => {
		if (!settle || settle.el !== host) return;
		const dt = Math.min(0.05, (now - last) / 1000);
		last = now;
		const t = (now - t0) / 1000;
		for (const p of pieces) {
			if (t < p.delay) { p.el.style.opacity = '0'; continue; }
			p.el.style.opacity = String(Math.max(0, Math.min(1, (duration - t) / 0.5)));
			step(p, dt, t, w, h);
			p.el.style.transform = `translate3d(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px,0) rotate(${p.rot.toFixed(0)}deg) scaleY(${(p.flip ?? 1).toFixed(2)})`;
		}
		if (t < duration) settle.raf = requestAnimationFrame(tick);
		else for (const p of pieces) p.el.remove();
	};
	settle.raf = requestAnimationFrame(tick);
}

function confetti(host) {
	const w = host.clientWidth, h = host.clientHeight;
	const pieces = Array.from({ length: 120 }, (_, i) => {
		const el = document.createElement('i');
		el.className = 'settle-bit';
		const sz = 7 + Math.random() * 7;
		el.style.cssText = `width:${sz}px;height:${sz * 0.6}px;background:${CONFETTI[i % CONFETTI.length]};border:1.5px solid ${SETTLE_INK};`;
		const ang = Math.PI * (0.15 + Math.random() * 0.7); // upward fan
		const sp = 250 + Math.random() * 450;
		return { el, delay: Math.random() * 0.25, x: w / 2, y: h * 0.62, vx: Math.cos(ang) * sp * (Math.random() < 0.5 ? -1 : 1), vy: -Math.sin(ang) * sp,
			rot: Math.random() * 360, spin: (Math.random() - 0.5) * 720, ph: Math.random() * 6.28, fl: 4 + Math.random() * 4 };
	});
	settleParticles(host, pieces, (p, dt, t) => {
		p.vy = Math.min(p.vy + 520 * dt, 190); // gravity, capped like paper in air
		p.vx *= 1 - 1.8 * dt;
		p.x += (p.vx + Math.sin(t * p.fl + p.ph) * 40) * dt;
		p.y += p.vy * dt;
		p.rot += p.spin * dt;
		p.flip = Math.cos(t * p.fl + p.ph);
	}, 3);
}

function throwTrash(host) {
	const w = host.clientWidth, h = host.clientHeight;
	const pieces = Array.from({ length: 25 }, (_, i) => {
		const el = document.createElement('i');
		el.className = 'settle-bit';
		el.innerHTML = TRASH[i % TRASH.length];
		const left = i % 2 === 0;
		return { el, delay: Math.random() * 1.3, x: left ? -34 : w + 4, y: h * (0.25 + Math.random() * 0.5), vx: (left ? 1 : -1) * (160 + Math.random() * 260), vy: -(180 + Math.random() * 280),
			rot: Math.random() * 360, spin: (Math.random() - 0.5) * 540, bounces: 0 };
	});
	settleParticles(host, pieces, (p, dt) => {
		p.vy += 900 * dt;
		p.x += p.vx * dt;
		p.y += p.vy * dt;
		p.rot += p.spin * dt;
		const floor = h - 34;
		if (p.y > floor) {
			p.y = floor;
			if (p.bounces++ < 3) { p.vy = -Math.abs(p.vy) * 0.45; p.vx *= 0.7; p.spin *= 0.6; }
			else { p.vy = 0; p.vx = 0; p.spin = 0; }
		}
	}, 3.6);
}

// ---------------------------------------------------- the crowd speaks ---

// Comic speech bubbles from the stands, by context: at most one every ~3 s,
// never over a cut-in. `force` skips the cooldown (fight start, the ending).
const crowd = { last: 0, hold: false, miss: [0, 0], nearKo: [false, false] };
function crowdReset() {
	crowd.last = 0; crowd.hold = false; crowd.miss = [0, 0]; crowd.nearKo = [false, false];
	const box = $('crowd');
	if (box) box.innerHTML = '';
}
function crowdSay(key, chance = 1, force = false) {
	const box = $('crowd');
	if (!box || crowd.hold || Math.random() >= chance) return;
	const now = performance.now();
	if (!force && now - crowd.last < 3000) return;
	crowd.last = now;
	const el = document.createElement('div');
	const left = Math.random() < 0.5;
	el.className = `crowd-bubble ${Math.random() < 0.5 ? 'is-tail-up' : 'is-tail-down'}`;
	el.textContent = word(`crowd.${key}`).replace('BRAVER!!', crowd.verb ? `${crowd.verb}!` : 'Here it comes!');
	el.style.setProperty('--tilt', `${(Math.random() * 8 - 4).toFixed(1)}deg`);
	const x = 4 + Math.random() * 22; // % from its own edge of the window
	el.style[left ? 'left' : 'right'] = `${x}%`;
	el.style.top = `${10 + Math.random() * 6}px`;
	box.appendChild(el);
	setTimeout(() => el.remove(), 2400);
}

// What the crowd reacts to in a fight event.
function crowdReact(e) {
	const hp = (s) => (fight?.f?.[s] ? fight.f[s].hp / fight.f[s].maxHp : 1);
	if (e.kind === 'hit') {
		crowd.miss[e.by] = 0;
		const target = 1 - e.by;
		if (!e.blocked && hp(target) < 0.15 && !crowd.nearKo[target] && fight?.f?.[target]?.hp > 0) { crowd.nearKo[target] = true; crowdSay('nearKo', 0.9); }
		else if (e.crit) crowdSay('crit', 0.5);
		else if (hp(e.by) < 0.35 && hp(e.by) < hp(target)) crowdSay('comeback', 0.5);
	} else if (e.kind === 'miss') {
		if (++crowd.miss[e.by] >= 3) { crowd.miss[e.by] = 0; crowdSay('streak', 0.8); }
	} else if (e.kind === 'parry') crowdSay('parry', 0.6);
	else if (e.kind === 'status') {
		if (e.status === 'burning') crowdSay('burn', 0.7);
		else if (e.status === 'frozen' || e.status === 'chilled') crowdSay('freeze', 0.5);
		else if (e.status === 'poisoned') crowdSay('poison', 0.6);
	} else if (e.kind === 'ko' && !e.timeout) crowdSay('ko', 1, true);
}

const popSlotUse = [];
function onFightEvent(e, names) {
	// A killing ultimate: the KO (sound, text, crowd) waits for its blow to land.
	const kc = arenaView?.cine;
	if (e.kind === 'ko' && kc?.kill && !kc.hit) { (kc.after ||= []).push(() => onFightEvent(e, names)); return; }
	crowdReact(e);
	if (e.kind === 'status' && STATUS_SOUND[e.status]) sfx.play(STATUS_SOUND[e.status][0], { volume: STATUS_SOUND[e.status][1] });
	if (e.kind === 'status' && e.status === 'staggered') staggerUntil[e.on] = performance.now() + 900;
	if (stage?.view === arenaView) arenaView.event(e);
	const side = e.kind === 'hit' || e.kind === 'poke' ? e.by : e.kind === 'miss' ? (e.dodged ? 1 - e.by : e.by) : e.kind === 'status' || e.kind === 'parry' ? e.on : -1;
	if (e.kind === 'shot') return; // the arena shows it flying; the hit gets the line
	if (e.kind !== 'miss' || Math.random() < 0.5) logLine(describeEventL(e, names), side, e.kind === 'hit' && e.crit);
	const box = $('bursts');
	const r = box.getBoundingClientRect();
	const at = (s) => (arenaView && stage?.view === arenaView ? arenaView.project(s, r.width, r.height) : { x: r.width * (s ? 0.72 : 0.28), y: r.height * 0.35 });
	// Scatter: each fighter's words take turns on a ring of slots around their head and shoulders (outer side),
	// least recently used first, so simultaneous words never sit on one point. Each follows the live fighter.
	const SLOTS = [[1.0, -0.9], [1.6, -0.2], [1.2, 0.7], [0.3, -1.5], [0.4, 1.1], [1.9, -1.0]];
	const sz0 = Math.min(1.15, Math.max(0.7, r.width / 900)) * (e.kind === 'hit' && fight?.f?.[e.by]?.dmg ? Math.min(1.2, Math.max(0.8, 0.8 + 0.2 * e.dmg / fight.f[e.by].dmg)) : 1);
	const pop = (cls, text, s, dy = 0) => {
		const el = document.createElement('div');
		el.className = cls;
		if (text instanceof Node) el.append(text); else el.textContent = text;
		el.style.setProperty('--pop-sz', sz0.toFixed(2));
		box.appendChild(el);
		const hw = (el.offsetWidth / 2) * sz0 + 6, hh = (el.offsetHeight / 2) * sz0 + 6;
		const used = (popSlotUse[s] ||= SLOTS.map(() => 0));
		let k = 0;
		for (let i = 1; i < SLOTS.length; i++) if (used[i] < used[k]) k = i;
		used[k] = performance.now() + Math.random();
		const R = 62 * sz0, out = s ? 1 : -1;
		const ox = out * SLOTS[k][0] * R + (Math.random() * 14 - 7), oy = SLOTS[k][1] * R + (Math.random() * 14 - 7);
		const place = () => {
			const p = at(s);
			// Edge clamping, so words near an edge are never cut off (they're centred on their point).
			el.style.left = `${Math.min(r.width - hw, Math.max(hw, p.x + ox))}px`;
			el.style.top = `${Math.min(r.height - hh, Math.max(hh, p.y + oy))}px`;
		};
		place();
		el.style.setProperty('--tilt', `${(Math.random() * 16 - 8).toFixed(1)}deg`);
		// Re-projected every frame while it lives (shake, knock-back and camera moves can't detach it). Wall-clock
		// life, so a hit-stop freeze never eats it: always >= 0.9 s.
		const born = performance.now();
		const follow = () => {
			if (!el.isConnected) return;
			place();
			if (performance.now() - born < 1000) requestAnimationFrame(follow); else el.remove();
		};
		requestAnimationFrame(follow);
		// setTimeout(() => el.remove(), 1000);
	};
	const bubble = (cls, text, s, dy = 0) => pop(`bubble ${cls}`, text, s, dy);
	if (e.kind === 'hit') {
		const target = 1 - e.by;
		// Lifesteal gets a slurp now and then.
		if (!e.blocked && fight?.f?.[e.by]?.lifesteal > 0 && Math.random() < 0.5) bubble('is-lifesteal', word('lifesteal'), e.by, 60);
		// A signature move shouts its own name, biggest of all.
		// An ultimate shouts its name in the cut-in instead, not here.
		if (e.sig && !e.cin && !matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const type = (e.by ? duel?.opp : duel?.player)?.type;
		// A cloaked foe's signature stays a censor mosaic.
		if (e.sig && duel?.cloaked && e.by === 1) pop('burst is-crit is-signature is-masked', maskedWord(nm.verb(e.verb), '#ffd36a'), target, -30);
		else if (e.sig) pop('burst is-crit is-signature', nm.verb(e.verb), target, -30);
		else if (e.crit) pop('burst is-crit', word('crit'), target, -30);
		else if (e.blocked) pop('burst is-block', word('block'), target, -30);
		else if (HIT_WORDS.has(type)) pop(`burst is-t-${type}`, word(`hit.${type}`), target, -30);
		else pop('burst', nm.verb(e.verb), target, -30);
	} else if (e.kind === 'parry') {
		pop('burst is-parry', word('parry'), e.on, -30);
		bubble('is-thrown', word('thrown'), e.by, 40);
	} else if (e.kind === 'ko') {
		pop(e.timeout ? 'burst is-time' : 'burst is-ko', word(e.timeout ? 'time' : 'ko'), 1 - e.winner, -20);
	} else if (e.kind === 'poke') {
		pop('burst is-poke', word('poke'), 1 - e.by, -20);
	} else if (e.kind === 'status') {
		const on = e.on;
		switch (e.status) {
			case 'cracked': pop('burst is-crack', word('crack'), on, -10); arenaView?.crack(on); break;
			case 'second wind': bubble('is-wind', word('wind'), on, 60); break;
			case 'thorns': bubble('is-thorns', word('thorns'), on, 60); break;
			case 'struck by lightning': bubble('is-lightning', word('lightning'), on, 60); break;
			case 'frozen': bubble('is-frost', word('frozen'), on, 60); break;
			case 'chilled': bubble('is-frost', tx('status.chill', { n: e.stacks }), on, 60); break;
			case 'burning': bubble('is-burn', word('burn'), on, 60); break;
			case 'poisoned': bubble('is-poison', word('poison'), on, 60); break;
			case 'staggered': bubble('is-stun', word('stagger'), on, 60); break;
			default: bubble('is-miss', nm.status(e.status), on, 60);
		}
	} else if (e.kind === 'miss') {
		if (e.dodged) bubble('is-dodge', word('dodge'), 1 - e.by, 20);
		else bubble('is-miss', word('miss'), 1 - e.by, 20);
	}
}

const HIT_WORDS = new Set(['sword', 'axe', 'blunt', 'spear', 'scythe', 'staff', 'bow', 'gun']);

function statusText(f) {
	if (f.frozen > 0) return tx('stat.frozen');
	const bits = f.cracked ? [tx('stat.cracked')] : [];
	if (f.burn > 0) bits.push(tx('stat.burning'));
	if (f.venom > 0) bits.push(tx('stat.poison', { n: f.venom }));
	if (f.frost > 0) bits.push(tx('status.chill', { n: f.frost }));
	return bits.join(' · ');
}

// ---- status icons under each HUD card: ink-style SVG, a countdown ring and
// a stack number. Built once per status, then updated every tick.
const FX_ICON = {
	burn: '<path d="M16 3c1 6 8 9 8 17a8 8 0 0 1-16 0c0-4 2-6 4-8 0 3 2 4 3 4 0-4-1-8 1-13z" fill="#ff8a2b"/><path d="M16 28a4 4 0 0 1-4-4c0-3 3-4 4-7 1 3 4 4 4 7a4 4 0 0 1-4 4z" fill="#ffd36a" stroke="none"/>',
	poison: '<path d="M16 3C11 11 7 15 7 20a9 9 0 0 0 18 0c0-5-4-9-9-17z" fill="#6fbf4a"/><path d="M12 20a4 4 0 0 0 3 4" stroke="#f8f0de" stroke-width="2"/>',
	chill: '<path d="M16 4v24M6 10l20 12M26 10L6 22M12 5l4 3 4-3M12 27l4-3 4 3" stroke="#2f5fd0"/>',
	frozen: '<path d="M6 8l10-4 10 4v14l-10 6-10-6z" fill="#bfe3ff"/><path d="M6 8l10 5 10-5M16 13v15" stroke-width="1.8"/>',
	stagger: '<path d="M16 4l2.4 5.6 6 .6-4.5 4 1.4 6-5.3-3.2-5.3 3.2 1.4-6-4.5-4 6-.6z" fill="#ffd36a"/><path d="M5 22l1 2.4 2.6.2-2 1.7.6 2.5-2.2-1.4-2.2 1.4.6-2.5-2-1.7 2.6-.2z" fill="#ffd36a" stroke-width="1.4"/>',
	cracked: '<path d="M16 2l5 5-1 17h-8L11 7z" fill="#e9e4d6"/><path d="M7 24h18M16 24v6" /><path d="M16 4l-3 7 4 3-3 6" stroke="#d9352c" stroke-width="2.2"/>',
	thorns: '<path d="M16 3l3 8 8-1-6 6 6 8-9-2-2 7-2-7-9 2 6-8-6-6 8 1z" fill="#6a9a3a"/>',
	wind: '<path d="M6 22c0-9 8-15 20-16-1 12-7 20-16 20z" fill="#8ee08a"/><path d="M8 24C14 17 18 13 24 9" stroke-width="1.8"/>',
};
const FX_LABEL = {
	burn: () => tx('stat.burning'),
	poison: (n) => tx('stat.poison', { n }),
	chill: (n) => tx('status.chill', { n }),
	frozen: () => tx('stat.frozen'),
	stagger: () => tx('fx.stagger'),
	cracked: () => tx('stat.cracked'),
	thorns: () => tx('fx.thorns'),
	wind: () => tx('fx.wind'),
};
const fxEls = [new Map(), new Map()]; // side -> status -> element
const fxPeak = [{}, {}]; // the longest a timed status has been seen, to size its ring
const staggerUntil = [0, 0];

function resetFx() {
	for (let i = 0; i < 2; i++) {
		fxEls[i].clear();
		fxPeak[i] = {};
		staggerUntil[i] = 0;
		$(`fx-${i}`).innerHTML = '';
	}
}

// What is on a fighter now: [key, share of the ring left (null: no countdown), stack count].
function fxActive(m, side) {
	const out = [];
	const timed = (key, left, max, n) => {
		fxPeak[side][key] = Math.max(fxPeak[side][key] || 0, left, max || 0);
		out.push([key, Math.min(1, left / fxPeak[side][key]), n]);
	};
	if (m.frozen > 0) timed('frozen', m.frozen);
	if (m.burn > 0) timed('burn', m.burn, 3);
	if (m.venomT > 0 && m.venom > 0) timed('poison', m.venomT, 5, m.venom);
	if (m.frost > 0 && !(m.frozen > 0)) timed('chill', m.slowT, 4, m.frost);
	const stag = staggerUntil[side] - performance.now();
	if (stag > 0) out.push(['stagger', stag / 900, 0]);
	if (m.cracked) out.push(['cracked', null, 0]);
	if (m.thorns > 0) out.push(['thorns', null, 0]);
	if (m.secondWind) out.push(['wind', null, 0]);
	return out;
}

function syncFx(m, side) {
	const row = $(`fx-${side}`), els = fxEls[side];
	const active = fxActive(m, side);
	const keep = new Set(active.map((a) => a[0]));
	for (const [key, el] of els) {
		if (keep.has(key)) continue;
		el.remove();
		els.delete(key);
		fxPeak[side][key] = 0; // the next one sizes its own ring
	}
	for (const [key, share, n] of active) {
		let el = els.get(key);
		if (!el) {
			el = document.createElement('span');
			el.className = `fx is-${key}${share === null ? ' is-static' : ''}`;
			el.innerHTML = `<svg class="fx-ring" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" pathLength="100"/></svg><svg class="fx-icon" viewBox="0 0 32 32" fill="none" stroke="#111" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round">${FX_ICON[key]}</svg><b></b>`;
			els.set(key, el);
			row.appendChild(el);
		}
		if (share !== null) el.style.setProperty('--p', share.toFixed(3));
		const label = FX_LABEL[key](n);
		if (el.dataset.label !== label) {
			el.dataset.label = label;
			el.title = label;
			el.querySelector('b').textContent = n > 1 || key === 'chill' ? String(n) : '';
		}
	}
}

// The durability pips: how many of the eight are still lit, and a flash
// whenever one goes out. 'worn' under a third; 'cracked' when it has gone.
function syncWear(m, side) {
	const box = $(`wear-${side}`);
	const pips = box.querySelectorAll('.wear-pips i');
	const unbreakable = m.maxIntegrity === Infinity;
	const share = unbreakable ? 1 : Math.max(0, m.integrity) / (m.maxIntegrity || 1);
	const lit = unbreakable ? pips.length : m.cracked ? 0 : Math.max(1, Math.ceil(share * pips.length - 1e-6));
	const state = unbreakable ? 'unbreakable' : m.cracked ? 'cracked' : share <= 1 / 3 ? 'worn' : 'ok';
	if (box.dataset.state !== state) box.dataset.state = state;
	if (box.dataset.lit !== String(lit)) {
		const dropped = box.dataset.lit !== undefined && lit < Number(box.dataset.lit);
		box.dataset.lit = String(lit);
		pips.forEach((p, i) => p.classList.toggle('on', i < lit));
		if (dropped) {
			box.classList.remove('is-flash');
			void box.offsetWidth;
			box.classList.add('is-flash');
		}
	}
}

// The sim lands a blow the moment it is stepped, but a cinematic strike or a
// life-steal drain plays out after. The bar keeps the earlier HP until the
// view's impact (a signature cinematic's hit; the drain's ~0.55 s), then
// shows the sim's HP. hpHold[side] = { hp, rel() } while held.
let hpHold = [null, null];
const DRAIN_MS = 550;
function holdHp(evs, pre) {
	const f = fight?.f;
	if (!f || (fight.over && !arenaView?.cine?.kill)) return;
	const c = arenaView?.cine;
	if (c && !c.hit && stage?.view === arenaView) {
		// A signature cinematic began: both bars wait for the blow.
		let t0 = 0;
		for (let i = 0; i < 2; i++) {
			const lag = i === c.by && f[i].lifesteal > 0 ? DRAIN_MS : 0;
			hpHold[i] = { hp: hpHold[i]?.hp ?? pre[i], rel: () => {
				if (arenaView?.cine === c && !c.hit) return false;
				t0 ||= performance.now();
				return performance.now() - t0 >= lag;
			} };
		}
		return;
	}
	// A life-stealing blow: the heal shows as the drain reaches the striker.
	for (const e of evs) {
		if (e.kind !== 'hit' || !(f[e.by].lifesteal > 0) || hpHold[e.by] || f[e.by].hp <= pre[e.by]) continue;
		const until = performance.now() + DRAIN_MS;
		hpHold[e.by] = { hp: pre[e.by], rel: () => performance.now() >= until };
	}
}

function updateHud() {
	const f = (fight || arenaView?.fight)?.f;
	if (!f) return;
	for (let i = 0; i < 2; i++) {
		if (hpHold[i]?.rel()) hpHold[i] = null;
		const hpNow = hpHold[i] ? hpHold[i].hp : f[i].hp;
		$(`hp-${i}`).style.width = `${(100 * hpNow) / f[i].maxHp}%`;
		// This runs every frame: only touch the number when it changes.
		const num = $(`hp-num-${i}`), text = `${Math.max(0, Math.ceil(hpNow))} / ${Math.round(f[i].maxHp)}`;
		if (num.textContent !== text) num.textContent = text;
		syncWear(f[i], i);
		syncFx(f[i], i);
		$(`status-${i}`).textContent = statusText(f[i]);
	}
}

let lastCard = null;
// Every event of the current duel, in order (fight.events only keeps the last step); feeds the result summary.
let duelEvents = [];
let duelRng = 1;

async function endFight(won, f) {
	if (stage) stage.timeScale = 1;
	const ranked = duel.ranked;
	// if (ranked) won = ranked.result.winner === 0; // the Worker has the last word
	if (ranked) {
		// The Worker has the last word; a differing local replay is a rules mismatch worth seeing in the console.
		if ((won ? 0 : 1) !== ranked.result.winner) console.warn('OneCraft: local replay disagrees with the Worker', { seed: ranked.seed, local: won ? 0 : 1, worker: ranked.result.winner });
		won = ranked.result.winner === 0;
	}
	// The fanfare already played during the settle and ended with the stamp.
	roster = null; // fresh challengers after every duel
	// Ranked bouts count on the ladder, not in the practice record.
	// const rec = ranked ? null : store.data.weapons.find((w) => w.id === duel.playerId);
	// Fights you start count on your armory weapon, ranked ones too (the ladder keeps its own record).
	const rec = store.data.weapons.find((w) => w.id === (ranked ? ranked.localId : duel.playerId));
	if (rec) {
		// Only ranked fights count in a weapon's wins/losses; friendly ones keep a separate tally.
		// Ranked tallies come from the server's entry (shown via recordOf), so no separate local count is kept for them.
		// if (ranked) {
		// 	if (won) rec.wins = (rec.wins || 0) + 1;
		// 	else rec.losses = (rec.losses || 0) + 1;
		// } else if (won) rec.friendlyWins = (rec.friendlyWins || 0) + 1;
		// else rec.friendlyLosses = (rec.friendlyLosses || 0) + 1;
		if (!ranked) {
			if (won) rec.friendlyWins = (rec.friendlyWins || 0) + 1;
			else rec.friendlyLosses = (rec.friendlyLosses || 0) + 1;
		}
	}
	// if (!ranked) {
	if (rec || !ranked) {
		if (won) store.data.wins++;
		else store.data.losses++;
		store.save();
	}
	const scr = document.querySelector('[data-screen="result"]');
	scr.classList.toggle('is-loss', !won);
	show('result');
	// Thump the stamp down again each time.
	const stampEl = $('result-stamp');
	stampEl.style.animation = 'none';
	void stampEl.getBoundingClientRect();
	stampEl.style.animation = '';
	$('result-title').textContent = won ? tx('result.victory') : tx('result.defeat');
	const hpLeft = Math.round(f.f[0].hp);
	// $('result-note').textContent = won
	// 	? tx('result.win', { name: nm.weapon(duel.player), hp: hpLeft, s: Math.round(f.time) })
	// 	: tx('result.loss', { name: duel.cloaked ? tx('online.hidden') : nm.weapon(duel.opp), s: Math.round(f.time) });
	{
		const lang = getLang();
		const winner = f.f[won ? 0 : 1];
		const summary = summaryOf({
			lang, won,
			weapon: nm.weapon(duel.player),
			foeWeapon: duel.cloaked ? tx('online.hidden') : nm.weapon(duel.opp),
			fighter: WIELDERS[duel.wielder] ? nm.wielder(duel.wielder) : '',
			foeFighter: WIELDERS[duel.foe?.wielder] ? nm.wielder(duel.foe.wielder) : '',
			time: Math.round(f.time),
			hp: Math.round(winner.hp),
			maxHp: Math.round(winner.maxHp),
			finish: finishOf(f, duelEvents),
			events: duelEvents,
			rng: duelRng,
		});
		$('result-note').textContent = summary.headline + (summary.line ? (lang === 'zh' ? '' : ' ') + summary.line : '');
	}
	document.querySelector('[data-action="rematch"]').hidden = !!ranked;
	renderRankedResult(won);
	$('card-img').removeAttribute('src');
	$('card-img').alt = tx('result.cardAlt');
	const weapon = { ...duel.player, ...(rec || {}) };
	let snap = null;
	if (await threeReady) {
		try { snap = stage.snapshot(weapon); } catch (err) { console.warn(err); }
	}
	lastCard = await drawCard(weapon, snap, { result: won ? 'win' : 'loss' });
	$('card-img').src = lastCard.toDataURL('image/png');
}

// ------------------------------------------------------------- armory ---

// The chosen duel weapon is stored with the save (null = the latest forged).
let duelWeaponId = null;
const setDuelWeapon = (id) => { duelWeaponId = id; store.data.duelWeaponId = id; store.save(); };
// True while the armory is picking the duel weapon (opened from the duel card).
let pickingDuel = false;
// Set when the pick is for a ranked champion slot rather than the practice weapon.
let pickSlot = null;
const ARENA_KINDS = ['colosseum', 'temple'];
let arenaTurn = Math.floor(Math.random() * ARENA_KINDS.length);

// The relic a repeat discovery led to: its card is scrolled to and flashed.
let armoryFocus = null;
// A weapon's ranked tally: the server's numbers when it has an entry (so the armory and the entry agree), else the local ranked fights it started.
const recordOf = (w) => { const c = entryOf(w); return c ? { ...w, wins: c.wins || 0, losses: c.losses || 0 } : w; };
let meAsked = false;
// How the armory is ordered; ties stay newest first.
const SORTS = {
	new: () => 0,
	rarity: (a, b) => gradeRank(b) - gradeRank(a) || (b.strength ?? 0) - (a.strength ?? 0),
	wins: (a, b) => (b.wins || 0) - (a.wins || 0) || (a.losses || 0) - (b.losses || 0),
	type: (a, b) => kindLabel(a).localeCompare(kindLabel(b), getLang()),
};
const gradeRank = (w) => ['common', 'rare', 'legendary', 'unique'].indexOf(rarityKey(w)); // no power: -1
const armorySort = () => (Object.hasOwn(SORTS, store.data.armorySort ?? '') ? store.data.armorySort : 'new');
const sortedArmory = () => [...store.data.weapons].reverse().map((w) => recordOf(w)).sort(SORTS[armorySort()]);
$('armory-sort').addEventListener('change', (e) => {
	store.data.armorySort = e.target.value;
	store.save();
	renderArmory();
});

function renderArmory() {
	if (!meAsked && !rk.me && acct()?.key && !acct().recovery) {
		meAsked = true;
		onlineApi.me().then((me) => { rk.me = me; if (current === 'armory') renderArmory(); }).catch(() => { meAsked = false; });
	}
	const list = $('armory');
	const weapons = sortedArmory();
	$('armory-sort').value = armorySort();
	$('armory-sort-row').hidden = weapons.length < 2;
	$('armory-empty').hidden = weapons.length > 0;
	$('armory-hint').hidden = weapons.length === 0 || pickingDuel;
	$('armory-pick').hidden = !pickingDuel;
	if (pickingDuel) $('armory-pick-text').textContent = pickSlot != null ? tx('armory.pickSlot', { n: pickSlot + 1 }) : tx('armory.pick');
	list.innerHTML = '';
	for (const w of weapons) {
		const li = document.createElement('li');
		// A relic's card is framed in gold and its stamp glows.
		li.className = `ink-box armory-item${w.oddity ? ' is-relic' : ''}`;
		if (w.oddity && w.oddity === armoryFocus) li.classList.add('is-found');
		li.tabIndex = 0;
		li.setAttribute('role', 'button');
		li.setAttribute('aria-label', tx(pickingDuel ? 'armory.pickAria' : 'armory.inspect', { name: nm.weapon(w) }));
		// if (pickingDuel && w.id === (pickSlot != null ? slotChamp(pickSlot)?.record?.id : duelWeapon()?.id)) li.classList.add('is-picked');
		if (pickingDuel && (pickSlot != null ? (slotChamp(pickSlot) && sameEntry(slotChamp(pickSlot), w)) : w.id === duelWeapon()?.id)) li.classList.add('is-picked');
		// Grade in the corner; then name, type, power, blessing and record.
		// Sharing lives on the weapon's own page.
		const t = TRAITS[w.trait], bl = BLESSINGS[w.blessing];
		li.innerHTML = `
			<span class="rarity-badge armory-rarity" hidden></span>
			<svg class="thumb" viewBox="0 0 100 100" aria-hidden="true"><path d="${outlinePath(w.outline)}" /></svg>
			<p class="weapon-name"></p>
			<p class="armory-type">${esc(kindLabel(w))}</p>
			<p class="armory-kit">${t ? `<span class="armory-power" style="--chip:${powerInk(w.trait)}">${esc(nm.trait(w.trait))}</span>` : `<span class="armory-none">${tx('armory.noPower')}</span>`}${bl ? `<span class="armory-bless">${blessingIcon(w.blessing)}${esc(nm.blessing(w.blessing))}</span>` : ''}</p>
			<p class="armory-record"><span class="rec-w">${tx('armory.w', { n: w.wins || 0 })}</span> <span class="rec-l">${tx('armory.l', { n: w.losses || 0 })}</span> ${rankTag(w)}</p>`;
		li.querySelector('.weapon-name').textContent = nm.weapon(w);
		setRarityBadge(li.querySelector('.armory-rarity'), w);
		// In pick mode a tap chooses the duel weapon and returns to the duels.
		const open = () => {
			if (pickingDuel && pickSlot != null) {
				const slot = pickSlot;
				duelsView = 'ranked';
				show('duels');
				sendChampion(slot, w);
			} else if (pickingDuel) { setDuelWeapon(w.id); show('duels'); } else inspect(w.id);
		};
		li.addEventListener('click', open);
		li.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open()));
		list.appendChild(li);
	}
}

// ---- share: any saved weapon's card, from the armory or its inspector ----

let shareCard = null, shareName = 'weapon';
async function openShare(rec) {
	const dlg = $('share-modal');
	const w = hydrate(rec);
	shareName = w.name || 'weapon';
	const shownName = nm.weapon(w) || shareName;
	$('share-img').removeAttribute('src');
	dlg.showModal();
	let snap = null;
	if (await threeReady) {
		try { snap = stage.snapshot(w); } catch (err) { console.warn(err); }
	}
	shareCard = await drawCard(w, snap);
	$('share-img').src = shareCard.toDataURL('image/png');
	$('share-img').alt = tx('share.alt', { name: shownName });
}
$('share-modal').addEventListener('click', (e) => { if (e.target === $('share-modal')) $('share-modal').close(); });

// ---- the weapon view, expanded: the live stage itself moves into a dialog ----

// It keeps its zoom and angle, and the 3D stage follows the new size by itself.
// An empty box holds its place on the page until it comes back.
function expandShowcase() {
	const dlg = $('view-modal'), box = $('showcase-stage'), btn = $('showcase-expand');
	const gap = document.createElement('div');
	gap.className = 'stage ink-box';
	const label = (key) => { btn.dataset.i18nAria = key; btn.setAttribute('aria-label', tx(key)); };
	box.replaceWith(gap);
	dlg.append(box);
	label('show.shrink');
	dlg.addEventListener('close', () => {
		gap.replaceWith(box);
		label('show.expand');
		btn.focus({ preventScroll: true });
	}, { once: true });
	dlg.showModal();
	showcaseView?.burst();
}
$('view-modal').addEventListener('click', (e) => { if (e.target === $('view-modal')) $('view-modal').close(); });

// The one confirm dialog. `text` is ready to show; `ok` and `cancel` are string keys.
function askConfirm({ text, ok, cancel, danger }, onOk) {
	const dlg = $('confirm');
	$('confirm-text').textContent = text;
	$('confirm-ok').dataset.i18n = ok;
	$('confirm-cancel').dataset.i18n = cancel;
	$('confirm-ok').classList.toggle('btn-danger', danger);
	$('confirm-ok').classList.toggle('btn-primary', !danger);
	applyStatic(dlg);
	dlg.returnValue = '';
	dlg.onclose = () => { if (dlg.returnValue === 'ok') onOk(); };
	dlg.showModal();
}

function confirmDelete(w, after) {
	askConfirm({ text: tx('confirm.text', { name: nm.weapon(w) }), ok: 'confirm.melt', cancel: 'confirm.keep', danger: true }, () => {
		store.data.weapons = store.data.weapons.filter((x) => x.id !== w.id);
		if (duelWeaponId === w.id) setDuelWeapon(null);
		store.save();
		after?.();
	});
}

// -------------------------------------------------------------- duels ---

function duelWeapon() {
	return store.data.weapons.find((w) => w.id === duelWeaponId) || latestWeapon();
}

// ---- the Duel tab: online players' weapons and the house's, mixed ----
// duelOpps: { forId, pending, list } for the duel weapon on screen. list holds
// { house, c } (a house fighter from the roster) and { online, o, foe } (another
// player's weapon). Refetched each visit; offline it is the house alone.
// A list on screen is never reordered or replaced: late arrivals join the end.
let duelOpps = null;
let duelBusy = '', duelMsg = '';
const shuffled = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
// The Worker keeps the local id (cleaned) after your player id.
const cidOf = (id) => String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
const sameEntry = (c, w) => c.weaponId === `${acct()?.playerId}_${cidOf(w.id)}` || c.record?.id === w.id;
// Your ranked entry for a local weapon, if it is one.
const entryOf = (w) => (w && (rk.me?.champions || []).find((c) => sameEntry(c, w))) || null;
// A ranked entry's place in the top 50 (0 outside it), from the leaderboard, fetched lazily and refetched after a rated duel.
function rankPos(c) {
	if ((!rk.tagIds || rk.tagStale) && !rk.tagBusy && acct()?.key) {
		rk.tagBusy = true;
		onlineApi.leaderboard(store.data.weapons.map((x) => x.oddity).filter(Boolean))
			.then((rows) => { rk.tagIds = rows.slice(0, 50).map((r) => r.weaponId); rk.tagStale = false; })
			.catch(() => { rk.tagIds = rk.tagIds || []; })
			.finally(() => { rk.tagBusy = false; if (current === 'armory') renderArmory(); else if (current === 'duels' && duelsView === 'practice') renderDuels(); });
	}
	return (rk.tagIds || []).indexOf(c.weaponId) + 1;
}
const rankTier = (pos) => (pos === 1 ? 'gold' : pos === 2 ? 'silver' : pos === 3 ? 'bronze' : pos <= 10 && pos ? 'top' : pos ? 'board' : 'none');
// Rank tag for a ranked weapon: "#3 · 1061" in the top 50, else just the rating.
// c: a ranked entry/opponent ({ weaponId, rating }); defaults to your entry for the local weapon w.
function rankTag(w, c = entryOf(w)) {
	if (!c) return '';
	const pos = rankPos(c), n = Math.round(c.rating ?? 0);
	const aria = pos ? tx('online.rankAria', { pos, n }) : tx('online.ratedAria', { n });
	return `<span class="rank-tag is-${rankTier(pos)}" role="img" aria-label="${esc(aria)}">${pos ? `#${pos} · ` : ''}${n}</span>`;
}
// Just the "#3" beside an opponent's name; nothing outside the top 50.
function rankChip(c) {
	const pos = rankPos(c);
	if (!pos) return '';
	return `<span class="rank-tag rank-pos is-${rankTier(pos)}" role="img" aria-label="${esc(tx('online.rankAria', { pos, n: Math.round(c.rating ?? 0) }))}">#${pos}</span>`;
}

function loadDuelOpps(w) {
	if (duelOpps?.forId === w.id) return;
	const mark = duelOpps = { forId: w.id, pending: true, list: null };
	// No answer in good time: show the house fighters rather than keep waiting.
	setTimeout(() => {
		if (duelOpps !== mark || mark.list) return;
		mark.list = rosterFor(w).map((c) => ({ house: true, c }));
		if (current === 'duels' && duelsView === 'practice') renderDuels();
	}, 1500);
	(async () => {
		// Who you are (for the Ranked tag and rating-near matching), when you have an account.
		if (acct()?.key && !rk.me) { try { rk.me = await onlineApi.me(); } catch { /* unranked */ } }
		try { return await onlineApi.opponents(entryOf(w)?.weaponId || null, 6); } catch { return []; }
	})().then((rows) => {
		if (duelOpps !== mark) return;
		// const house = rosterFor(w).map((c) => ({ house: true, c }));
		// The default roster is 4 fighters; the mix needs up to 6 house ones.
		const house = makeRoster(w, 6).list.map((c) => ({ house: true, c }));
		const mine = acct()?.playerId;
		const online = [];
		for (const o of rows || []) {
			// if (online.length >= house.length) break;
			if (online.length >= 4) break;
			if (!o?.weaponId || !o.record?.outline || (mine && o.weaponId.startsWith(`${mine}_`))) continue;
			try {
				const rec = o.record;
				online.push({ online: true, o, foe: { wielder: WIELDERS[rec.wielder] ? rec.wielder : WIELDER_KEYS[0], weapon: hydrate(rec), source: { online: true }, cloaked: isCloaked(o.relic, rec) } });
			} catch { /* a record we can't read: skip it */ }
		}
		mark.pending = false;
		// mark.list = shuffled([...online, ...house.slice(0, Math.max(0, house.length - online.length))]);
		// Up to 4 online weapons, house fighters fill to 6 (at least 2), shuffled.
		// If the house is already showing, it stays put and the online ones go after it.
		mark.list = mark.list ? [...mark.list, ...online] : shuffled([...online, ...shuffled(house).slice(0, Math.max(2, 6 - online.length))]);
		if (current === 'duels' && duelsView === 'practice') renderDuels();
	});
}

// A challenger card: the framed weapon; who, what and the fighter a line each; the rating over the Fight button.
const challengerCard = ({ thumb, grade, owner, chip = '', name, type, rarity, fighterKey, fighter, side, btn }) => `
	${framed(thumb, grade)}
	<div class="opp-text">
		<p class="opp-line opp-owner"><span class="opp-clip">${esc(owner)}</span>${chip}</p>
		<p class="opp-line weapon-name"><span class="opp-clip">${esc(name)}</span></p>
		<p class="opp-line"><span class="armory-type opp-clip">${esc(type)}</span>${rarity}</p>
		<p class="opp-line opp-fighter"><span class="opp-fighter-icon" style="--icon-bg:${WIELDERS[fighterKey].look.body}" aria-hidden="true">${faceInner(fighterKey)}</span><span class="opp-clip">${esc(fighter)}</span></p>
	</div>
	<div class="opp-side">${side}${btn}</div>`;

// An online rating, and how far it is from your entry's (only when your weapon has one).
function ratingBlock(o, entry) {
	const n = Math.round(o.rating ?? 0);
	const gap = entry ? n - Math.round(entry.rating ?? 0) : null;
	const diff = gap === null ? '' : ` <i class="opp-gap${gap > 0 ? ' is-up' : gap < 0 ? ' is-down' : ''}">(${gap > 0 ? '+' : gap < 0 ? '\u2212' : ''}${Math.abs(gap)})</i>`;
	return `<span class="opp-rating" aria-label="${esc(tx('online.foeRating', { n }))}"><small>${esc(tx('online.ratingWord'))}</small><span><b>${n}</b>${diff}</span></span>`;
}

const duelTag = (cls, text) => `<span class="duel-tag ${cls}">${esc(text)}</span>`;

async function rankedDuelFrom(entry, o, wielder = null) {
	if (duelBusy) return;
	duelBusy = o.weaponId;
	duelMsg = '';
	renderDuels();
	try {
		const res = await onlineApi.duel(entry.weaponId, o.weaponId, wielder);
		if (res.rules !== RULES_VERSION) throw new onlineApi.OnlineError('rules', 409); // safety net: never replay across rule versions
		// Both sides exactly as the Worker fought them (sanitised), not our copies.
		const rec = res.opponent?.record || o.record;
		const relic = res.opponent?.relic ?? o.relic;
		const owner = res.opponent?.owner ?? o.owner ?? '';
		const mine = res.champion?.record || entry.record;
		const foe = { wielder: rec.wielder, weapon: hydrate(rec), source: {} };
		entry.rating = res.ratingAfter;
		rk.tagStale = true;
		if (res.winner === 0) entry.wins = (entry.wins || 0) + 1; else entry.losses = (entry.losses || 0) + 1;
		duelBusy = '';
		rk.stale = true;
		duelOpps = null;
		// startDuel(mine, foe, mine.wielder, { seed: res.seed, cloaked: isCloaked(relic, rec), result: res, owner });
		startDuel(mine, foe, WIELDERS[res.challengerWielder] ? res.challengerWielder : (wielder || mine.wielder), { seed: res.seed, cloaked: isCloaked(relic, rec), result: res, owner, localId: store.data.weapons.find((w) => sameEntry(entry, w))?.id });
		return;
	} catch (err) { duelMsg = errText(err); }
	duelBusy = '';
	renderDuels();
}

function renderDuels() {
	syncDuelsView();
	if (duelsView !== 'practice') return renderOnline();
	const w = duelWeapon();
	if (w) loadDuelOpps(w);
	const entry = entryOf(w);
	// Until we know whether you have an account's entries, don't flash "Unranked".
	const known = !acct()?.key || !!rk.me || !duelOpps?.pending;
	// $('duel-weapon').textContent = w ? nm.weapon(w) : tx('duels.nothing');
	const card = $('duel-card');
	card.hidden = !w;
	if (w) {
		const t = TRAITS[w.trait];
		card.setAttribute('aria-label', tx('duels.swapAria', { name: nm.weapon(w) }));
		card.innerHTML = `
			${framed(`<svg class="thumb duel-card-thumb" viewBox="0 0 100 100" aria-hidden="true"><path d="${outlinePath(w.outline)}" /></svg>`, gradeOf(w))}
			<div class="duel-card-body">
				<p class="weapon-name"></p>
				<p class="duel-kind"><span class="armory-type">${esc(kindLabel(w))}${t ? ` · ${esc(nm.trait(w.trait))}` : ''}</span>${rarityStamp(w)}</p>
				${known ? `<p class="duel-tags">${entry ? duelTag('is-ranked', tx('online.tagRanked')) + rankTag(w) : duelTag('is-friendly', tx('online.tagUnranked'))}</p>` : ''}
			</div>
			<button class="btn btn-small" data-action="swap-duel-weapon">${tx('duels.swap')}</button>`;
		card.querySelector('.weapon-name').textContent = nm.weapon(w);
	}
	const msgEl = $('duel-msg');
	msgEl.hidden = !duelMsg;
	msgEl.textContent = duelMsg;
	const list = $('opponents');
	list.innerHTML = '';
	if (!w) {
		const li = document.createElement('li');
		li.innerHTML = `<button class="btn btn-primary btn-big">${tx('duels.first')}</button>`;
		li.querySelector('button').addEventListener('click', () => show('draw'));
		list.appendChild(li);
		return;
	}
	// Challengers: the fighter and the weapon they carry, in plain sight.
	// While the online answer is awaited there is no list yet: say so, so nothing
	// appears only to be swapped under a finger.
	// for (const c of rosterFor(w)) {
	if (!duelOpps.list) {
		const li = document.createElement('li');
		li.className = 'screen-sub';
		li.textContent = tx('online.loading');
		list.appendChild(li);
	}
	const items = duelOpps.list || [];
	for (const it of items) {
		const li = document.createElement('li');
		li.className = 'ink-box opponent challenger';
		if (it.house) {
			const c = it.c;
			const cw = c.weapon;
			li.innerHTML = challengerCard({
				thumb: outlineSvg(cw.outline, 'opp-thumb'), grade: gradeOf(cw), owner: nm.wielder(c.wielder), name: nm.weapon(cw),
				type: kindLabel(cw) + (c.source.armory ? tx('duels.forgedByYou') : ''), rarity: rarityStamp(cw),
				fighterKey: c.wielder, fighter: nm.role(c.wielder), side: duelTag('is-house', tx('online.tagHouse')),
				btn: `<button class="btn btn-small btn-primary">${tx('duels.fight')}</button>`,
			});
			li.querySelector('button').addEventListener('click', () => chooseFighter(w, c, 'duels'));
		} else {
			const o = it.o, r = o.record;
			const cloaked = it.foe.cloaked;
			const busy = duelBusy === o.weaponId;
			li.classList.toggle('is-cloaked', cloaked);
			li.innerHTML = challengerCard({
				thumb: cloaked ? clothSvg('opp-thumb') : outlineSvg(r.outline, 'opp-thumb'), grade: gradeOf(r, cloaked), owner: o.owner || '?', chip: rankChip(o),
				name: cloaked ? tx('online.hidden') : nm.weapon(r), type: cloaked ? tx('online.relicCloth') : kindLabel(r), rarity: rarityStamp(r, cloaked),
				fighterKey: it.foe.wielder, fighter: `${nm.wielder(it.foe.wielder)} · ${nm.role(it.foe.wielder)}`, side: ratingBlock(o, entry),
				btn: `<button class="btn btn-small btn-primary"${duelBusy ? ' disabled' : ''}>${busy ? tx('online.fighting') : tx('duels.fight')}</button>`,
			});
			// Ranked weapon: a rated duel on the Worker. Otherwise a plain local fight.
			// li.querySelector('button').addEventListener('click', () => (entry ? rankedDuelFrom(entry, o) : chooseFighter(w, it.foe, 'duels')));
			// A ranked weapon picks its fighter in the chooser first, like any duel.
			li.querySelector('button').addEventListener('click', () => (entry ? chooseFighter(w, it.foe, 'duels', null, { entry, o }) : chooseFighter(w, it.foe, 'duels')));
		}
		list.appendChild(li);
	}
}

// ------------------------------------------------------- ranked online ---

// Which duels view is open: practice (offline), ranked (online) or the board.
let duelsView = 'practice';
// Everything the ranked view shows. stale = fetch again next time it renders.
const rk = { stale: true, me: null, loading: false, msg: '', busy: '', restoring: false, found: null, history: null, board: null, boardBusy: false, typed: '' };
const acct = () => store.data.online || null;
const slotChamp = (slot) => rk.me?.champions?.find((c) => c.slot === slot) || null;

const ONLINE_ERR = { network: 'online.err.network', limit: 'online.err.limit', auth: 'online.err.auth', bad: 'online.err.bad', rules: 'online.err.rules', server: 'online.err.server' };
const errText = (err) => tx(ONLINE_ERR[err?.kind] || 'online.err.network');

// A relic under cloth: the weapon's place is kept, its shape is not shown.
const clothSvg = (cls) => `<svg class="${cls} cloth-thumb" viewBox="0 0 100 100" aria-hidden="true"><path class="cloth" d="M22 92 L30 16 Q50 6 70 16 L78 92 Q64 84 50 92 Q36 84 22 92Z"/><path class="fold" d="M36 28 Q50 38 64 28 M33 50 Q50 60 67 50 M31 72 Q50 82 69 72"/><text x="50" y="60" text-anchor="middle">?</text></svg>`;
const outlineSvg = (outline, cls) => `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true"><path d="${outlinePath(outline)}" /></svg>`;
// Cloaked = a relic (the Worker names it by key) that you haven't found yourself.
const relicKey = (relic, rec) => (typeof relic === 'string' ? relic : rec?.oddity || null);
const isCloaked = (relic, rec) => !!(relic || rec?.oddity) && !ownedRelic(relicKey(relic, rec));

function timeAgo(at) {
	const secs = Math.max(0, (Date.now() - onlineApi.toMs(at)) / 1000);
	if (secs < 60) return tx('online.agoNow');
	if (secs < 3600) return tx('online.agoMin', { n: Math.floor(secs / 60) });
	if (secs < 86400) return tx('online.agoHour', { n: Math.floor(secs / 3600) });
	return tx('online.agoDay', { n: Math.floor(secs / 86400) });
}
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');

function syncDuelsView() {
	$('duels-practice').hidden = duelsView !== 'practice';
	$('online').hidden = duelsView === 'practice';
	for (const b of $('duels-seg').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.view === duelsView));
}

// What to fetch for the view on screen (once per visit).
function loadOnline() {
	if (current !== 'duels' || !rk.stale) return;
	if (duelsView === 'ranked' && acct()?.key && !acct().recovery) {
		rk.stale = false;
		rk.loading = true;
		rk.found = null;
		Promise.all([
			onlineApi.me().then((me) => { rk.me = me; rk.msg = ''; }),
			onlineApi.history().then((h) => { rk.history = h.slice(0, 30); }).catch(() => { rk.history = rk.history || []; }),
		]).catch((err) => { rk.msg = errText(err); }).finally(() => { rk.loading = false; renderOnline(); });
	} else if (duelsView === 'board') {
		rk.stale = false;
		rk.boardBusy = true;
		rk.msg = '';
		const owned = store.data.weapons.map((w) => w.oddity).filter(Boolean);
		onlineApi.leaderboard(owned)
			.then((rows) => { rk.board = rows.slice(0, 50); })
			.catch((err) => { rk.msg = errText(err); })
			.finally(() => { rk.boardBusy = false; renderOnline(); });
		// The board also marks your own champions: fetch them if we don't have them.
		if (acct()?.key && !rk.me) onlineApi.me().then((me) => { rk.me = me; renderOnline(); }).catch(() => {});
	}
}

function renderOnline() {
	if (current !== 'duels' || duelsView === 'practice') return;
	loadOnline();
	const box = $('online');
	const msg = rk.msg ? `<p class="online-msg" role="status">${esc(rk.msg)}</p>` : '';
	if (duelsView === 'board') {
		box.innerHTML = renderBoard(msg);
		return;
	}
	if (!acct()?.key) {
		box.innerHTML = renderJoin(msg);
		return;
	}
	if (acct().recovery) {
		box.innerHTML = `
			<div class="ink-box online-recovery">
				<h3 class="online-h">${tx('online.recoveryTitle')}</h3>
				<p class="online-code" data-bind="online-code">${esc(acct().recovery)}</p>
				<p class="screen-sub">${tx('online.recoveryNote')}</p>
				<div class="btn-row">
					<button class="btn" data-action="online-copy">${tx('online.copy')}</button>
					<button class="btn btn-primary" data-action="online-gotit">${tx('online.gotIt')}</button>
				</div>
			</div>`;
		return;
	}
	const slots = onlineApi.SLOTS.map((slot) => {
		const c = slotChamp(slot);
		if (!c) {
			return `<li class="ink-box champ-slot is-empty"><div class="champ-body"><p class="armory-type">${tx('online.slot', { n: slot + 1 })} · ${tx('online.slotEmpty')}</p>
				<button class="btn btn-small btn-primary" data-action="ranked-set" data-slot="${slot}">${tx('online.setChampion')}</button></div></li>`;
		}
		const r = c.record || {};
		const searching = rk.busy === `find${slot}`;
		const wk = WIELDERS[r.wielder] ? r.wielder : null;
		return `<li class="ink-box champ-slot is-viewable" data-action="ranked-view" data-slot="${slot}" tabindex="0" role="button" aria-label="${esc(tx("armory.inspect", { name: nm.weapon(r) }))}">
			${framed(outlineSvg(r.outline, "thumb champ-thumb"), gradeOf(r))}
			<div class="champ-body">
				<p class="armory-type">${tx("online.slot", { n: slot + 1 })}</p>
				<p class="weapon-name">${esc(nm.weapon(r))}</p>
				<p class="armory-type">${esc(kindLabel(r))} · ${tx("online.rating", { n: Math.round(c.rating ?? 0) })}</p>
				<p class="armory-record"><span class="rec-w">${tx("armory.w", { n: c.wins || 0 })}</span> <span class="rec-l">${tx("armory.l", { n: c.losses || 0 })}</span> ${rarityStamp(r)}</p>
                <span style="display: flex; align-items: center; gap: 8px;">
				<p class="champ-fighter">${wk ? `<span class="champ-fighter-icon" style="--icon-bg:${WIELDERS[wk].look.body}" aria-hidden="true">${faceInner(wk)}</span><span>${esc(nm.wielder(wk))}</span>` : ""}</p>
                <button class="btn btn-small" data-action="ranked-fighter" data-slot="${slot}"${rk.busy ? " disabled" : ""}>${tx("online.changeFighter")}</button>
				</span>
				<div class="btn-row champ-actions">
					<!-- <button class="btn btn-small btn-primary" data-action="ranked-find" data-slot="${slot}"${rk.busy ? " disabled" : ""}>${searching ? tx("online.searching") : tx("online.find")}</button> -->
					<button class="btn btn-small" data-action="ranked-set" data-slot="${slot}">${tx("online.changeChampion")}</button>
					<button class="btn btn-small" data-action="ranked-retire" data-slot="${slot}"${rk.busy ? " disabled" : ""}>${tx("online.retire")}</button>
				</div>
			</div></li>`;
	}).join('');
	let foe = '';
	if (rk.found) {
		const o = rk.found.opp, r = o.record || {};
		const cloaked = isCloaked(o.relic, r);
		const fighting = rk.busy === 'fight';
		foe = `<div class="ink-box foe-card${cloaked ? ' is-cloaked' : ''}">
			<p class="online-h">${tx('online.foeTitle', { owner: esc(o.owner || '?') })}</p>
			<p class="opp-weapon">${cloaked ? clothSvg('opp-thumb') : outlineSvg(r.outline, 'opp-thumb')}<span><b>${esc(cloaked ? tx('online.hidden') : nm.weapon(r))}</b> · ${esc(cloaked ? tx('online.relicCloth') : kindLabel(r))} · ${tx('online.foeRating', { n: Math.round(o.rating ?? 0) })}</span></p>
			<div class="btn-row">
				<button class="btn btn-primary" data-action="ranked-fight"${rk.busy ? ' disabled' : ''}>${fighting ? tx('online.fighting') : tx('online.fight')}</button>
				<button class="btn btn-small" data-action="ranked-find" data-slot="${rk.found.slot}"${rk.busy ? ' disabled' : ''}>${tx('online.again')}</button>
			</div></div>`;
	}
	const hist = (rk.history || []).map((h) => `<li class="hist-row ${h.won ? 'is-won' : 'is-lost'}">
			<span class="hist-main">${tx('online.histRow', { you: esc(nm.weapon({ name: h.you, customName: h.youCustom, oddity: h.youOddity })), foe: esc(nm.weapon({ name: h.foe, customName: h.foeCustom, oddity: h.foeOddity })), owner: esc(h.owner) })}</span>
			<span class="hist-res"><b>${h.won ? tx('online.won') : tx('online.lost')}</b> ${signed(h.delta)}</span>
			<span class="hist-when">${esc(timeAgo(h.at))}</span></li>`).join('');
	box.innerHTML = `
		<p class="online-hello">${tx('online.hello', { name: esc(acct().name || '') })}</p>
		${msg}
		${rk.loading && !rk.me ? `<p class="screen-sub">${tx('online.loading')}</p>` : ''}
		<h3 class="online-h">${tx('online.champions')}</h3>
		<ul class="opponents champ-slots">${slots}</ul>
		${foe}
		<h3 class="online-h">${tx('online.history')}</h3>
		${hist ? `<ul class="hist-list">${hist}</ul>` : `<p class="screen-sub">${tx('online.historyEmpty')}</p>`}`;
}

function renderJoin(msg) {
	const has = rk.restoring;
	return `<div class="ink-box online-join">
		<h3 class="online-h">${has ? tx('online.haveCode') : tx('online.joinTitle')}</h3>
		${has ? '' : `<p class="screen-sub">${tx('online.joinSub')}</p>`}
		<input class="online-input" type="text" maxlength="${has ? 64 : onlineApi.NAME_MAX}" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(rk.typed)}" placeholder="${esc(tx(has ? 'online.codePh' : 'online.namePh'))}" aria-label="${esc(tx(has ? 'online.codePh' : 'online.namePh'))}" />
		${msg}
		<div class="btn-row">
			<button class="btn btn-primary" data-action="${has ? 'online-restore' : 'online-join'}"${rk.busy ? ' disabled' : ''}>${has ? tx('online.restore') : tx('online.join')}</button>
		</div>
		<button class="link-btn" data-action="online-restore-toggle">${has ? tx('online.noCode') : tx('online.haveCode')}</button>
	</div>`;
}

function renderBoard(msg) {
	const mine = new Set((rk.me?.champions || []).map((c) => c.weaponId));
	const rows = (rk.board || []).map((r, i) => {
		const cloaked = !!r.relic && !r.outline;
		const key = relicKey(r.relic, null);
		// const name = cloaked ? tx('online.hidden') : key ? nm.oddity(key, r.name) : r.name;
		const name = cloaked ? tx('online.hidden') : nm.weapon({ name: r.name, customName: r.customName, oddity: key });
		const type = r.relic ? tx('kind.relic') : nm.type(r.type).toLowerCase();
		return `<li class="ink-box board-row${mine.has(r.weaponId) ? " is-mine" : ""}${r.relic ? " is-relic" : ""}">
			<span class="board-rank">${i + 1}</span>
			${framed(cloaked ? clothSvg("thumb board-thumb") : outlineSvg(r.outline, "thumb board-thumb"), gradeOf(r, cloaked))}
			<div class="board-body"><p class="weapon-name">${esc(name)}${mine.has(r.weaponId) ? ` <small class="board-you">${tx("online.yours")}</small>` : ""}</p>
				<p class="armory-type">${getLang() === "zh" ? `${esc(r.owner || "?")}的${esc(type)}` : `${esc(type)} · ${tx("online.by", { owner: esc(r.owner || "?") })}`}</p>
                <span class="armory-record"><span class="rec-w">${tx("armory.w", { n: r.wins || 0 })}</span> <span class="rec-l">${tx("armory.l", { n: r.losses || 0 })}</span> ${rarityStamp(r, cloaked)}</span>
                </div>
			<div class="board-score"><b>${Math.round(r.rating ?? 0)}</b></div></li>`;
	}).join('');
	const body = rk.boardBusy ? `<p class="screen-sub">${tx('online.loading')}</p>`
		: rows ? `<ol class="board-list">${rows}</ol>`
		: rk.msg ? `<button class="btn btn-small" data-action="online-retry">${tx('online.retry')}</button>` : `<p class="screen-sub">${tx('online.boardEmpty')}</p>`;
	return `<h3 class="online-h">${tx('online.boardTitle')}</h3>${msg}${body}`;
}

async function onlineJoin() {
	const input = $('online').querySelector('.online-input');
	rk.typed = input?.value || ''; // kept, so a failed join doesn't empty the box
	const name = rk.typed.trim();
	if (!name || [...name].length > onlineApi.NAME_MAX) { rk.msg = tx('online.err.name'); renderOnline(); return; }
	rk.busy = 'join';
	rk.msg = '';
	renderOnline();
	try {
		const r = await onlineApi.register(name);
		store.data.online = { playerId: r.playerId, key: r.key, name: r.name || name, recovery: r.recovery };
		store.save();
		onlineApi.setKey(r.key);
		rk.typed = '';
		rk.me = null;
		rk.stale = true;
	} catch (err) { rk.msg = err?.kind === 'bad' ? tx('online.err.name') : errText(err); }
	rk.busy = '';
	renderOnline();
}

async function onlineRestore() {
	rk.typed = $('online').querySelector('.online-input')?.value || '';
	const code = rk.typed.trim();
	if (!code) { rk.msg = tx('online.err.code'); renderOnline(); return; }
	rk.busy = 'restore';
	rk.msg = '';
	renderOnline();
	try {
		const r = await onlineApi.recover(code);
		store.data.online = { playerId: r.playerId, key: r.key, name: r.name || '' };
		store.save();
		onlineApi.setKey(r.key);
		rk.restoring = false;
		rk.typed = '';
		rk.me = null;
		rk.stale = true;
	} catch (err) { rk.msg = errText(err); }
	rk.busy = '';
	renderOnline();
}

async function onlineCopy(btn) {
	const code = acct()?.recovery;
	if (!code) return;
	try {
		await navigator.clipboard.writeText(code);
		btn.textContent = tx('online.copied');
	} catch {
		// No clipboard access: select the code so a long-press can copy it.
		const el = $('online-code');
		const sel = getSelection();
		const range = document.createRange();
		range.selectNodeContents(el);
		sel.removeAllRanges();
		sel.addRange(range);
	}
}

// What the Worker is sent for a champion: the saved weapon, with the fighter
// who'll carry it (the last one you chose), and without your practice record.
function championRecord(w) {
	const { wins, losses, ...rest } = w;
	const wielder = WIELDERS[store.data.lastFighter] ? store.data.lastFighter : WIELDER_KEYS[0];
	// The server swaps a name over 24 characters for a random one (older weapons can have one).
	if (rest.customName && rest.name) rest.name = [...rest.name].slice(0, 24).join('').trim();
	return { ...rest, wielder };
}

async function sendChampion(slot, w, wielder = null) {
	rk.msg = tx('online.sending');
	rk.busy = 'send';
	renderOnline();
	try {
		await onlineApi.putChampions([{ slot, record: wielder ? { ...championRecord(w), wielder } : championRecord(w) }]);
		rk.me = await onlineApi.me();
		rk.msg = tx('online.champSet', { name: nm.weapon(w) });
		rk.found = null;
	} catch (err) { rk.msg = errText(err); }
	rk.busy = '';
	renderOnline();
}

async function rankedRetire(slot) {
	rk.busy = 'retire';
	rk.msg = '';
	renderOnline();
	try {
		await onlineApi.removeChampion(slot);
		rk.me = await onlineApi.me();
		if (rk.found?.slot === slot) rk.found = null;
	} catch (err) { rk.msg = errText(err); }
	rk.busy = '';
	renderOnline();
}

async function rankedFind(slot) {
	const c = slotChamp(slot);
	if (!c || rk.busy) return;
	rk.busy = `find${slot}`;
	rk.msg = '';
	renderOnline();
	try {
		const res = await onlineApi.findMatch(c.weaponId);
		if (!res) { rk.found = null; rk.msg = tx('online.noOpponent'); } else rk.found = { slot, opp: res.opponent || res };
	} catch (err) { rk.found = null; rk.msg = errText(err); }
	rk.busy = '';
	renderOnline();
}

async function rankedFight(wielder = null) {
	const f = rk.found;
	const c = f && slotChamp(f.slot);
	if (!c || rk.busy) return;
	rk.busy = 'fight';
	rk.msg = '';
	renderOnline();
	try {
		const res = await onlineApi.duel(c.weaponId, f.opp.weaponId, wielder);
		if (res.rules !== RULES_VERSION) throw new onlineApi.OnlineError('rules', 409); // safety net: never replay across rule versions
		// Both sides exactly as the Worker fought them (sanitised), not our copies.
		const rec = res.opponent?.record || f.opp.record;
		const relic = res.opponent?.relic ?? f.opp.relic;
		const owner = res.opponent?.owner ?? f.opp.owner ?? '';
		const mine = res.champion?.record || c.record;
		const foe = { wielder: rec.wielder, weapon: hydrate(rec), source: {} };
		// The champion fights as the Worker has it, so the same fight plays.
		c.rating = res.ratingAfter;
		rk.tagStale = true;
		if (res.winner === 0) c.wins = (c.wins || 0) + 1; else c.losses = (c.losses || 0) + 1;
		rk.found = null;
		rk.busy = '';
		rk.stale = true;
		// startDuel(mine, foe, mine.wielder, { seed: res.seed, cloaked: isCloaked(relic, rec), result: res, owner });
		startDuel(mine, foe, WIELDERS[res.challengerWielder] ? res.challengerWielder : (wielder || mine.wielder), { seed: res.seed, cloaked: isCloaked(relic, rec), result: res, owner, localId: store.data.weapons.find((w) => sameEntry(c, w))?.id });
		return;
	} catch (err) { rk.msg = errText(err); }
	rk.busy = '';
	renderOnline();
}

// The result screen's ranked panel: the rating change and the rival's weapon.
function renderRankedResult(won) {
	const el = $('ranked-result');
	const r = duel?.ranked;
	el.hidden = !r;
	if (!r) return;
	const res = r.result;
	const rec = res.opponent?.record || {};
	const hide = duel.cloaked && !won;
	// Old line: after: Math.round(res.ratingAfter) -- now before + delta, so the three numbers always add up.
	el.className = `ink-box ranked-result ${won ? 'is-win' : 'is-loss'}`;
	el.innerHTML = `
		<p class="ranked-delta">${signed(res.delta)}</p>
		<p class="online-h">${tx('online.ratingChange', { before: Math.round(res.ratingBefore), after: Math.round(res.ratingBefore + res.delta), delta: signed(res.delta) })}</p>
		<p class="ranked-foe-delta">${tx('online.foeRatingChange', { owner: esc(r.owner || '?'), delta: signed(-(res.delta || 0)) })}</p>
		<p class="opp-weapon">${hide ? clothSvg('opp-thumb') : outlineSvg(rec.outline, 'opp-thumb')}<span>${getLang() === 'zh' ? `${esc(r.owner)}的<b>${esc(hide ? tx('online.hidden') : nm.weapon(rec))}</b> · ${esc(hide ? tx('kind.relic') : kindLabel(rec))}` : `<b>${esc(hide ? tx('online.hidden') : nm.weapon(rec))}</b> · ${esc(hide ? tx('kind.relic') : kindLabel(rec))} · ${tx('online.by', { owner: esc(r.owner) })}`}</span></p>
		<button class="btn btn-small" data-action="ranked-back">${tx('online.backRanked')}</button>`;
}

$('online').addEventListener('keydown', (e) => {
	if (e.key === 'Enter' && e.target.classList.contains('online-input')) (rk.restoring ? onlineRestore : onlineJoin)();
	if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('is-viewable')) { e.preventDefault(); e.target.click(); }
});

// -------------------------------------------------------------- smith ---

function renderSmith() {
	const d = store.data;
	const counts = {};
	for (const w of d.weapons) counts[w.type] = (counts[w.type] || 0) + 1;
	const fav = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
	const rows = [
		[tx('smith.forged'), d.weapons.length],
		[tx('smith.fav'), fav ? nm.type(fav[0]) : '—'],
		[tx('smith.won'), d.wins || 0],
		[tx('smith.lost'), d.losses || 0],
	];
	// A hinted relic's credit names it, so it waits until it's found.
	for (const el of document.querySelectorAll('[data-relic-credit]')) el.hidden = !ownedRelic(el.dataset.relicCredit);
	// The same stat tiles as the weapon page.
	$('smith-stats').innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(String(v))}</dd></div>`).join('');
}

// ----------------------------------------------------------- settings ---

const SOUND_CHANNELS = [
	{ bind: 'set-sound', isOff: sfx.isMuted, setOff: sfx.setMuted, volume: sfx.soundVolume, setVolume: sfx.setSoundVolume },
	{ bind: 'set-music', isOff: sfx.isMusicMuted, setOff: sfx.setMusicMuted, volume: sfx.musicVolume, setVolume: sfx.setMusicVolume },
];
function openSettings() {
	// A muted channel shows as 0.
	for (const c of SOUND_CHANNELS) $(c.bind).value = c.isOff() ? 0 : Math.round(c.volume() * 100);
	$('set-shake').checked = !store.data.noShake;
	sfx.preload(['anvil']);
	$('settings').showModal();
}
for (const c of SOUND_CHANNELS) {
	$(c.bind).addEventListener('input', (e) => {
		const v = e.target.value / 100;
		// 0 mutes and keeps the old level, so unmuting brings it back.
		if (!v) { c.setOff(true); return; }
		c.setVolume(v);
		if (c.isOff()) c.setOff(false);
	});
}
// Finger lifted: one sample, so the new level can be heard.
$('set-sound').addEventListener('change', () => sfx.play('anvil', { volume: 0.5 }));
$('set-shake').addEventListener('change', (e) => {
	store.data.noShake = !e.target.checked;
	store.save();
	mod3d?.setShake(e.target.checked);
});
$('settings').addEventListener('click', (e) => { if (e.target === $('settings')) $('settings').close(); });

// ------------------------------------------------------------ actions ---

const actions = {
	home: () => show('home'),
	tab: (el) => show(el.dataset.tab),
	draw: () => {
		if (current === 'read') dropDraft(); // an explicit Redraw
		show('draw');
	},
	'home-draw': () => {
		const kept = keptDraft();
		if (kept) resumeDraft(kept);
		else show('draw');
	},
	redraw: () => resetStroke(),
	read: () => goRead(),
	forge: () => {
		if (!ownedRelic(draft?.oddity)) return draft?.oddity ? goShowcase() : goForge(current === 'read');
		dropDraft(); // already owned: nothing left to finish
		armoryFocus = draft.oddity;
		show('armory');
		requestAnimationFrame(() => document.querySelector('.armory-item.is-found')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
		setTimeout(() => (armoryFocus = null), 0);
	},
	'back-read': () => { renderRead(); show('read'); },
	'draw-info': () => toggleInfo(),
	empower: async () => {
		// The work glows hot, the smith hammers it in a short cinematic, and it
		// comes to the quench. A tap on the stage (or Back) skips the lot.
		if (empowering) return;
		empowering = true;
		dropPaper();
		const screen = document.querySelector('[data-screen="forge"]');
		const stageEl = $('forge-stage');
		let skipped = false, wake, veil = null, flash = null, readied = false;
		const skipping = new Promise((res) => { wake = res; });
		const until = (p) => Promise.race([p, skipping]);
		const going = () => !skipped && current === 'forge';
		skipForge = () => { skipped = true; wake(); hallView?.skipSmithCinematic(); };
		stageEl.addEventListener('click', skipForge);
		try {
			const hall = (await until(threeReady)) ? ensureHallView() : null;
			if (hall && going()) {
				// A page still sliding in would trap the full-screen stage.
				for (const a of screen.getAnimations()) a.finish();
				if (stage.view === forgeView && forgeView.weapon && !reducedMotion()) {
					screen.classList.add('is-heating');
					forgeView.heatUp?.(0.7);
					sfx.play('status-burn', { volume: 0.4 });
					await until(new Promise((res) => setTimeout(res, 700)));
				}
				if (going()) { veil = shade('#000'); await until(veil.in(200)); }
				if (going() && await mount3d(stageEl, hall, () => {})) {
					stageEl.classList.add('is-smith-cin');
					stage.resize();
					readyQuench();
					readied = true;
					if (going()) {
						const played = hall.playSmithCinematic();
						veil.out(250);
						await played;
					}
					if (going() && !reducedMotion()) { flash = shade('#ffe9b0'); await until(flash.in(90)); }
				}
			}
		} catch (err) { console.warn(err); } finally {
			stageEl.removeEventListener('click', skipForge);
			stageEl.classList.remove('is-smith-cin');
			screen.classList.remove('is-heating');
			stage?.resize();
			skipForge = null;
			empowering = false;
		}
		try {
			if (current !== 'forge') return;
			if (!readied) readyQuench();
			const arrive = !!flash && !skipped;
			goEmpower('quench', { still: arrive });
			if (!arrive) return;
			quenchView?.arrive?.();
			[$('liquids'), $('liquid-card'), $('quench-help'), document.querySelector('[data-screen="empower"] .screen-actions')]
				.forEach((el, i) => enter(el, 0, { dy: 16, delay: 350 + i * 70 }));
		} finally {
			veil?.out(250);
			flash?.out(480);
		}
	},
	step: (el) => { const was = draft.step; draft.step = el.dataset.step; renderEmpower(); enterStep(was); syncHistory(); },
	'step-back': () => {
		const i = STEPS.indexOf(draft.step);
		if (i === 0) goForge();
		else { draft.step = STEPS[i - 1]; renderEmpower(); enterStep(STEPS[i]); }
		syncHistory();
	},
	'step-next': () => {
		const i = STEPS.indexOf(draft.step);
		if (i === STEPS.length - 1) goShowcase();
		else { draft.step = STEPS[i + 1]; renderEmpower(); enterStep(STEPS[i]); }
		syncHistory();
	},
	'quench-close': () => closeQuenchModal(),
	'power-badge': () => draft.trait && !(draft.roll && quenchView?.busy) && openQuenchModal(), // no peeking mid-plunge
	'forge-guide': () => $('forge-guide').showModal(),
	'note-info': () => {
		noteInfo = !noteInfo;
		renderSwatches();
	},
	'quench-go': () => quench(benchLiquid),
	'quench-keep': () => settleQuench(false),
	'quench-take': () => settleQuench(true),
	'showcase-expand': () => ($('view-modal').open ? $('view-modal').close() : expandShowcase()),
	zoom: (el) => showcaseView?.setZoom(showcaseView.zoom * (el.dataset.zoom === 'in' ? 0.85 : 1.18)),
	'wielder-prev': () => turnCarousel(-1),
	'wielder-next': () => turnCarousel(1),
	dice: () => {
		draft.name = randomNameL(draft.type, draft.trait);
		draft.customName = false;
		$('name').value = draft.name;
	},
	save: () => {
		saveDraft();
		show('armory');
	},
	// Save it, make it the duel weapon and go straight to the opponents.
	'save-fight': () => {
		const w = saveDraft();
		setDuelWeapon(w.id);
		duelsView = 'practice';
		show('duels');
	},
	'quick-duel': () => {
		const w = latestWeapon();
		if (w) chooseFighter(w, null, 'home');
		else show('draw');
	},
	'fighter-back': () => {
		const back = pending?.back || 'home';
		pending = null;
		if (back === 'entries') { duelsView = 'ranked'; show('duels'); }
		else if (back === 'showcase') show('showcase');
		else if (back === 'inspect' && inspectId) inspect(inspectId);
		else show(back);
	},
	'fighter-go': () => {
		if (!pending) return;
		store.data.lastFighter = pending.key;
		store.save();
		const { rec, foe, key, entrySlot, ranked } = pending;
		if (ranked) {
			// A rated duel: the Worker fights this fighter for the entry (its stored one stays).
			pending = null;
			if (ranked.o) { duelsView = 'practice'; show('duels'); rankedDuelFrom(ranked.entry, ranked.o, key); }
			else { duelsView = 'ranked'; show('duels'); rankedFight(key); }
			return;
		}
		if (entrySlot != null) {
			// Same record id to the same slot: the rating stays, the fighter changes.
			pending = null;
			duelsView = 'ranked';
			show('duels');
			sendChampion(entrySlot, rec, key);
			return;
		}
		startDuel(rec, foe, key);
	},
	melt: () => {
		const w = store.data.weapons.find((x) => x.id === inspectId);
		if (w) confirmDelete(w, () => show('armory'));
	},
	'swap-duel-weapon': () => {
		pickingDuel = true;
		show('armory');
	},
	'pick-cancel': () => show('duels'),
	'duels-view': (el) => {
		const views = [...$('duels-seg').querySelectorAll('button')].map((b) => b.dataset.view);
		const d = views.indexOf(el.dataset.view) - views.indexOf(duelsView);
		duelsView = el.dataset.view;
		rk.stale = duelsView === 'board' || (duelsView === 'ranked' && (!rk.me || !rk.history));
		renderDuels();
		if (d) enter($(duelsView === 'practice' ? 'duels-practice' : 'online'), Math.sign(d) * 22);
	},
	'online-join': () => onlineJoin(),
	'online-restore-toggle': () => { rk.restoring = !rk.restoring; rk.typed = ''; rk.msg = ''; renderOnline(); },
	'online-restore': () => onlineRestore(),
	'online-copy': (el) => onlineCopy(el),
	// The code is gone for good after this, so ask first.
	'online-gotit': () => askConfirm({ text: tx('online.codeSure'), ok: 'online.codeSaved', cancel: 'online.codeBack', danger: false }, () => {
		delete store.data.online.recovery;
		store.save();
		renderOnline();
		loadOnline();
	}),
	'online-retry': () => { rk.stale = true; rk.msg = ''; renderOnline(); loadOnline(); },
	'ranked-set': (el) => {
		if (!store.data.weapons.length) { rk.msg = tx('online.noWeapons'); renderOnline(); return; }
		pickingDuel = true;
		pickSlot = Number(el.dataset.slot);
		show('armory');
	},
	'ranked-fighter': (el) => {
		const c = slotChamp(Number(el.dataset.slot));
		if (!c?.record || rk.busy) return;
		// The armory's own record when it still exists; else the entry as the server holds it.
		const local = store.data.weapons.find((w) => sameEntry(c, w));
		chooseFighter({ ...(local || c.record), wielder: c.record.wielder }, null, 'entries', c.slot);
	},
	'ranked-view': (el) => inspectEntryWeapon(Number(el.dataset.slot)),
	'showcase-back': () => {
		if (inspectEntry) { inspectEntry = null; duelsView = 'ranked'; show('duels'); } else show('armory');
	},
	'ranked-retire': (el) => rankedRetire(Number(el.dataset.slot)),
	'ranked-find': (el) => rankedFind(Number(el.dataset.slot)),
	// 'ranked-fight': () => rankedFight(),
	'ranked-fight': () => {
		const f = rk.found;
		const c = f && slotChamp(f.slot);
		if (!c?.record || rk.busy) return;
		const local = store.data.weapons.find((w) => sameEntry(c, w));
		chooseFighter({ ...(local || c.record) }, null, 'entries', null, { slot: c.slot });
	},
	// 'ranked-back': () => { duelsView = 'ranked'; rk.stale = true; show('duels'); },
	'ranked-back': () => { duelsView = 'practice'; rk.stale = true; show('duels'); },
	'inspect-duel': () => {
		setDuelWeapon(inspectId);
		duelsView = 'practice';
		show('duels');
	},
	'fight-speed': () => {
		store.data.fastFight = !store.data.fastFight;
		store.save();
		speedLabel();
		syncArenaRate();
	},
	'skip-fight': () => skipFight(),
	settings: () => openSettings(),
	mute: () => sfx.setMuted(!sfx.isMuted()),
	'mute-music': () => sfx.setMusicMuted(!sfx.isMusicMuted()),
	rematch: () => {
		if (duel?.ranked) { duelsView = 'practice'; rk.stale = true; show('duels'); return; }
		const rec = store.data.weapons.find((w) => w.id === duel?.playerId);
		if (rec) startDuel(rec, duel.foe, duel.wielder);
		else show('home');
	},
	// Straight from the forge, before it is saved: the card shows the name as typed so far.
	'new-share': () => {
		if (!draft) return;
		const typed = ($('name').value || '').trim();
		openShare({ ...draft, name: draft.oddity ? ODDITIES[draft.oddity].name : typed || draft.name });
	},
	'inspect-share': () => {
		const rec = store.data.weapons.find((w) => w.id === inspectId);
		// The card shows the same tally as the armory: the server's count for a ranked entry.
		if (rec) openShare(recordOf(rec));
		// if (rec) openShare(rec);
	},
	lang: () => setLang(getLang() === 'zh' ? 'en' : 'zh'),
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

$('duel-card').addEventListener('keydown', (e) => {
	if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); actions['swap-duel-weapon'](); }
});
document.addEventListener('click', (e) => {
	const el = e.target.closest('[data-action]');
	if (!el || el.disabled) return;
	actions[el.dataset.action]?.(el);
});

// --------------------------------------------------------------- boot ---

// The language: static text is filled in by data-i18n, and a switch redoes
// the current screen's own text. The button names the language it switches to.
function syncLangUi() {
	// const b = $('lang-btn');
	// Every screen's language button (home, Armory, Duels, Smith) stays in step.
	for (const b of document.querySelectorAll('[data-action="lang"]')) {
		b.textContent = getLang() === 'zh' ? 'EN' : '中';
		b.lang = getLang() === 'zh' ? 'en' : 'zh';
		b.setAttribute('aria-label', tx('lang.aria'));
	}
	for (const el of document.querySelectorAll('[data-action="mute"]')) el.setAttribute('aria-label', tx(sfx.isMuted() ? 'audio.unmute' : 'audio.mute'));
	for (const el of document.querySelectorAll('[data-action="mute-music"]')) el.setAttribute('aria-label', tx(sfx.isMusicMuted() ? 'audio.unmuteMusic' : 'audio.muteMusic'));
}

function rerenderScreen() {
	if (current === 'armory') renderArmory();
	else if (current === 'duels') renderDuels();
	else if (current === 'smith') renderSmith();
	else if (current === 'read') readRelang();
	else if (current === 'forge' && draft) {
		$('part-tip').hidden = true;
		$('forge-stats').innerHTML = '';
		$('forge-type').textContent = nm.type(draft.type).toLowerCase();
		setPen(false);
		selectPart(activePart);
	} else if (current === 'empower' && draft) {
		$('empower-name').textContent = nm.type(draft.type).toLowerCase();
		if (quenchModal.open) fillQuenchModal();
		renderEmpower();
	} else if (current === 'showcase' && draft) renderShowcase(showcaseMode === 'new' ? draft : hydrate(inspectEntry ? (() => { const l = store.data.weapons.find((w) => w.id === inspectId); return l ? { ...l, wins: inspectEntry.rec.wins, losses: inspectEntry.rec.losses } : inspectEntry.rec; })() : (store.data.weapons.find((w) => w.id === inspectId) || draft)), false);
	else if (current === 'fighter') { fighterSub(); renderWielders(); }
	else if (current === 'arena') speedLabel();
}

onLangChange(() => {
	syncLangUi();
	rerenderScreen();
});

store.load();
duelWeaponId = store.data.duelWeaponId || null; // the saved duel weapon, once the save is read
onlineApi.setKey(store.data.online?.key);
applyStatic();
syncLangUi();
// Back is handled by the game. After a reload the browser still has the old
// entries, so showing home walks back to the base by itself.
history.scrollRestoration = 'manual';
histN = history.state?.ocN ?? 0;
if (history.state?.ocN == null) {
	try { history.replaceState({ ocN: 0 }, ''); } catch { /* odd contexts */ }
}
show('home');
