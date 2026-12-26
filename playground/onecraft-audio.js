// OneCraft sound: a small Web Audio player for the game's sound effects.
// Sounds are free packs (see onecraft-sounds/CREDITS.txt), mono AAC, and
// load only when a scene that uses them opens. Browsers keep audio silent
// until the player first taps, so the context starts on the first gesture.
// The mute choices and the two volumes are remembered.

const BASE = new URL('./onecraft-sounds/', import.meta.url);
const MUTE_KEY = 'oneCraft.muted'; // sound effects (and the crowd)
const MUSIC_MUTE_KEY = 'oneCraft.musicMuted';
const SOUND_VOL_KEY = 'oneCraft.soundVolume';
const MUSIC_VOL_KEY = 'oneCraft.musicVolume';

// Groups: a name plays one of its files at random, a little detuned, so
// repeats don't sound mechanical.
const GROUPS = {
	swing: ['swing-1', 'swing-2', 'swing-3', 'swing-4'],
	'swing-heavy': ['swing-heavy-1', 'swing-heavy-2'],
	'swing-staff': ['swing-staff-1', 'swing-staff-2'],
	clash: ['clash-1', 'clash-2', 'clash-3', 'clash-4', 'clash-5'],
	parry: ['parry-1', 'parry-2'],
	'parry-wood': ['parry-wood-1', 'parry-wood-2'],
	thud: ['thud-1', 'thud-2', 'thud-3', 'thud-4'],
	slice: ['slice-1', 'slice-2'],
	chop: ['chop'],
	anvil: ['anvil-1', 'anvil-2', 'anvil-3', 'anvil-4'],
	sizzle: ['sizzle-1', 'sizzle-2', 'sizzle-3'],
	'shout-knight': ['shout-knight-1', 'shout-knight-2'],
	'hurt-knight': ['hurt-knight-1', 'hurt-knight-2', 'hurt-knight-3'],
	'fall-knight': ['fall-knight-1', 'fall-knight-2'],
	'shout-brute': ['shout-brute-1', 'shout-brute-2'],
	'hurt-brute': ['hurt-brute-1', 'hurt-brute-2', 'hurt-brute-3'],
	'fall-brute': ['fall-brute-1', 'fall-brute-2'],
	'shout-mystic': ['shout-mystic-1', 'shout-mystic-2'],
	'hurt-mystic': ['hurt-mystic-1', 'hurt-mystic-2', 'hurt-mystic-3'],
	'fall-mystic': ['fall-mystic-1', 'fall-mystic-2'],
	'shout-monk': ['shout-monk-1', 'shout-monk-2'],
	'hurt-monk': ['hurt-monk-1', 'hurt-monk-2', 'hurt-monk-3'],
	'fall-monk': ['fall-monk-1'],
	'shout-duelist': ['shout-duelist-1', 'shout-duelist-2'],
	'hurt-duelist': ['hurt-duelist-1', 'hurt-duelist-2', 'hurt-duelist-3'],
	'fall-duelist': ['fall-duelist-1'],
	'bless-priest': ['bless-priest'],
	'bless-nun': ['bless-nun'],
	'bless-angel': ['bless-angel'],
	'bless-divine': ['bless-divine'],
	'bless-devil': ['bless-devil'],
	'bless-hercules': ['bless-hercules'],
	'crowd-ambience': ['crowd-ambience'],
	'crowd-roar': ['crowd-roar'],
	'hit-sword': ['hit-sword-1', 'hit-sword-2'],
	'hit-sword-crit': ['hit-sword-crit-1', 'hit-sword-crit-2'],
	'hit-axe': ['hit-axe-1', 'hit-axe-2'],
	'hit-axe-crit': ['hit-axe-crit-1', 'hit-axe-crit-2'],
	'hit-mace': ['hit-mace-1', 'hit-mace-2'],
	'hit-mace-crit': ['hit-mace-crit-1', 'hit-mace-crit-2'],
	'hit-blunt': ['hit-blunt-1', 'hit-blunt-2'],
	'hit-wood': ['hit-wood-1', 'hit-wood-2'],
	'hit-pierce': ['hit-pierce-1', 'hit-pierce-2'],
	'hit-crit': ['hit-crit-1', 'hit-crit-2'],
	'ko-thump': ['ko-thump-1', 'ko-thump-2'],
	break: ['break-1', 'break-2'],
	'bow-release': ['bow-release'],
	'bow-crit': ['bow-crit'],
	'bow-flyby': ['bow-flyby-1', 'bow-flyby-2'],
	dodge: ['dodge-1', 'dodge-2', 'dodge-3'],
	'status-burn': ['status-burn'],
	'status-freeze': ['status-freeze'],
	'status-storm': ['status-storm'],
	'status-poison': ['status-poison'],
};

let ctx = null, master = null, musicBus = null;
const buffers = new Map(); // file → AudioBuffer, or a Promise while loading
const loops = new Map(); // name → { src, gain }
let muted = false;
let musicMuted = false;
let soundVol = 1, musicVol = 1; // 0..1
const isVolume = (v) => typeof v === 'number' && v >= 0 && v <= 1;
// A missing or blank key means full volume (Number() would read it as 0).
const savedVolume = (key) => {
	const text = localStorage.getItem(key);
	const v = text?.trim() ? Number(text) : 1;
	return isVolume(v) ? v : 1;
};
try {
	muted = localStorage.getItem(MUTE_KEY) === '1'; musicMuted = localStorage.getItem(MUSIC_MUTE_KEY) === '1';
	soundVol = savedVolume(SOUND_VOL_KEY); musicVol = savedVolume(MUSIC_VOL_KEY);
} catch { /* private mode */ }
const listeners = new Set(), musicListeners = new Set();

function context() {
	if (ctx) return ctx;
	const AC = window.AudioContext || window.webkitAudioContext;
	if (!AC) return null;
	ctx = new AC();
	master = ctx.createGain();
	master.gain.value = muted ? 0 : soundVol;
	master.connect(ctx.destination);
	// Music has its own channel, so it can be muted apart from the effects.
	musicBus = ctx.createGain();
	musicBus.gain.value = musicMuted ? 0 : musicVol;
	musicBus.connect(ctx.destination);
	ctx.addEventListener('statechange', showState);
	showState();
	return ctx;
}

// Until then nothing can be heard, so the sound buttons show off.
const blocked = () => !!ctx && ctx.state !== 'running';
let waking = false; // the current tap or key is the one that starts the audio
function showState() {
	for (const fn of listeners) fn(muted || blocked());
	for (const fn of musicListeners) fn(musicMuted || blocked());
}

// Start (or resume) audio on the first tap or key: browsers require it.
function unlock(e) {
	const c = context();
	if (e.type !== 'touchend') waking = blocked();
	if (c && c.state !== 'running') c.resume().catch(() => {});
}
// Runs after the game's own click handling.
window.addEventListener('click', () => { if (waking) { waking = false; showState(); } });
for (const type of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(type, unlock, { capture: true, passive: true });

function fileBuffer(file) {
	if (buffers.has(file)) return buffers.get(file);
	const c = context();
	if (!c) return Promise.resolve(null);
	const p = fetch(new URL(`${file}.m4a`, BASE))
		.then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))))
		.then((data) => new Promise((res, rej) => c.decodeAudioData(data, res, rej)))
		.then((buf) => { buffers.set(file, buf); return buf; })
		.catch((err) => { console.warn('OneCraft: sound unavailable', file, err); buffers.set(file, null); return null; });
	buffers.set(file, p);
	return p;
}

// Load groups ahead of time (a scene opening), so the first hit isn't late.
export function preload(names) {
	return Promise.all(names.flatMap((n) => (GROUPS[n] || [n]).map(fileBuffer)));
}

// Time of a clip's loudest sample (cached on the buffer).
function clipPeak(buf) {
	if (buf.peakT == null) {
		const d = buf.getChannelData(0);
		let m = 0, at = 0;
		for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > m) { m = v; at = i; } }
		buf.peakT = at / buf.sampleRate;
	}
	return buf.peakT;
}

// Play one sound from a group. volume 0..1, rate around 1, pan -1..1.
export function play(name, { volume = 1, rate = 1, pan = 0, detune = 0.06, delay = 0, bus = 'sfx', peak = null } = {}) {
	const c = context();
	// Until the first tap the context is suspended: sounds started now would
	// all burst out at once when it wakes, so skip them.
	if (!c || (bus === 'music' ? musicMuted : muted) || c.state !== 'running') return;
	const files = GROUPS[name] || [name];
	const file = files[Math.floor(Math.random() * files.length)];
	const buf = buffers.get(file);
	if (!buf || buf instanceof Promise) { fileBuffer(file); return; } // not in yet: skip this one
	const src = c.createBufferSource();
	src.buffer = buf;
	src.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * detune);
	// peak: start late enough that the clip's loudest moment lands this many seconds from now (whooshes peaking at contact).
	if (peak != null) delay += Math.max(0, peak - clipPeak(buf) / src.playbackRate.value);
	const gain = c.createGain();
	gain.gain.value = volume;
	let node = src.connect(gain);
	if (pan && c.createStereoPanner) {
		const p = c.createStereoPanner();
		p.pan.value = Math.max(-1, Math.min(1, pan));
		node = node.connect(p);
	}
	node.connect(bus === 'music' ? musicBus : master);
	src.start(c.currentTime + delay);
}

// A looping bed (the crowd), faded in; stop() fades it out.
export async function loop(name, { volume = 0.4, fade = 1.2, bus = 'sfx' } = {}) {
	if (loops.has(name)) return;
	const c = context();
	if (!c) return;
	loops.set(name, null); // claimed while loading
	const buf = await fileBuffer((GROUPS[name] || [name])[0]);
	if (!buf || !loops.has(name) || loops.get(name)) return;
	const src = c.createBufferSource();
	src.buffer = buf;
	src.loop = true;
	const gain = c.createGain();
	gain.gain.setValueAtTime(0, c.currentTime);
	gain.gain.linearRampToValueAtTime(volume, c.currentTime + fade);
	src.connect(gain).connect(bus === 'music' ? musicBus : master);
	src.start(0, bus === 'music' ? 0 : Math.random() * buf.duration);
	loops.set(name, { src, gain });
}

export function stop(name, { fade = 0.8 } = {}) {
	const l = loops.get(name);
	loops.delete(name);
	if (!l || !ctx) return;
	l.gain.gain.cancelScheduledValues(ctx.currentTime);
	l.gain.gain.setValueAtTime(l.gain.gain.value, ctx.currentTime);
	l.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + fade);
	l.src.stop(ctx.currentTime + fade + 0.05);
}

// Background music: one track at a time, crossfaded. null stops it.
let currentMusic = null;
export function music(name, { volume = 0.22 } = {}) {
	if (name === currentMusic) return;
	if (currentMusic) stop(currentMusic, { fade: 1.2 });
	currentMusic = name;
	if (name) loop(name, { volume, fade: 1.6, bus: 'music' });
}

// Move a channel to a new level without a click.
function ramp(channel, value) {
	if (!channel || !ctx) return;
	channel.gain.cancelScheduledValues(ctx.currentTime);
	channel.gain.setTargetAtTime(value, ctx.currentTime, 0.05);
}

export function soundVolume() { return soundVol; }
export function setSoundVolume(v) {
	if (!isVolume(v)) return;
	soundVol = v;
	try { localStorage.setItem(SOUND_VOL_KEY, String(v)); } catch { /* private mode */ }
	ramp(master, muted ? 0 : soundVol);
}
export function musicVolume() { return musicVol; }
export function setMusicVolume(v) {
	if (!isVolume(v)) return;
	musicVol = v;
	try { localStorage.setItem(MUSIC_VOL_KEY, String(v)); } catch { /* private mode */ }
	ramp(musicBus, musicMuted ? 0 : musicVol);
}

// The tap that starts the audio still finds it off, so on a sound button it
// turns sound on rather than muting it.
export function isMuted() { return muted || waking; }

export function setMuted(on) {
	muted = !!on;
	try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch { /* private mode */ }
	ramp(master, muted ? 0 : soundVol);
	for (const fn of listeners) fn(muted);
}

export function onMuteChange(fn) { listeners.add(fn); fn(muted); }

export function isMusicMuted() { return musicMuted || waking; }
export function setMusicMuted(on) {
	musicMuted = !!on;
	try { localStorage.setItem(MUSIC_MUTE_KEY, musicMuted ? '1' : '0'); } catch { /* private mode */ }
	ramp(musicBus, musicMuted ? 0 : musicVol);
	for (const fn of musicListeners) fn(musicMuted);
}
export function onMusicMuteChange(fn) { musicListeners.add(fn); fn(musicMuted); }
